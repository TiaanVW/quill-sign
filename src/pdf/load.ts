import {
  AnnotationMode,
  GlobalWorkerOptions,
  OPS,
  Util,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type PageViewport,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument } from 'pdf-lib';
import type { FormFieldInfo, LoadedDoc, PageInfo, Rect, TextItem } from '../types';

GlobalWorkerOptions.workerSrc = workerUrl;

type Matrix = [number, number, number, number, number, number];

/** Longest side (points) for a page made from an image; A4 height. */
const MAX_IMAGE_SIDE = 842;

function sniff(b: Uint8Array): 'pdf' | 'png' | 'jpg' | undefined {
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  // Some PDFs have junk before the header.
  if (new TextDecoder().decode(b.subarray(0, 1024)).includes('%PDF-')) return 'pdf';
  return undefined;
}

async function imageToPdf(bytes: Uint8Array, type: 'png' | 'jpg'): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const img = type === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.width, img.height));
  const width = img.width * scale;
  const height = img.height * scale;
  doc.addPage([width, height]).drawImage(img, { x: 0, y: 0, width, height });
  return doc.save();
}

/** Axis-aligned top-left rect around PDF user-space points, in viewport space. */
function toRect(viewport: PageViewport, pts: number[][]): Rect {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of pts) {
    const [vx, vy] = viewport.convertToViewportPoint(x, y);
    xs.push(vx);
    ys.push(vy);
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

async function extractText(page: PDFPageProxy, viewport: PageViewport): Promise<TextItem[]> {
  const content = await page.getTextContent();
  const items: TextItem[] = [];
  for (const it of content.items) {
    if (!('str' in it) || !it.str.trim()) continue;
    const [a, b, c, d, e, f] = it.transform as Matrix;
    const along = Math.hypot(a, b) || 1;
    const size = it.height || Math.hypot(c, d);
    const up = Math.hypot(c, d) || 1;
    // Run goes `width` along the baseline direction and `size` up from it.
    const dx = [(a / along) * it.width, (b / along) * it.width];
    const dy = [(c / up) * size, (d / up) * size];
    items.push({
      str: it.str,
      rect: toRect(viewport, [
        [e, f],
        [e + dx[0], f + dx[1]],
        [e + dy[0], f + dy[1]],
        [e + dx[0] + dy[0], f + dx[1] + dy[1]],
      ]),
    });
  }
  return items;
}

const STROKE_OPS = new Set<number>([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke]);
const FILL_OPS = new Set<number>([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke]);

/**
 * Horizontal rules from vector paths: stroked horizontal segments and thin
 * filled rectangles. pdf.js v6 emits `constructPath` as
 * [paintOp, [Float32Array of DrawOPS], minMax] in user space, so we track the CTM.
 */
async function extractLines(page: PDFPageProxy, viewport: PageViewport): Promise<Rect[]> {
  const { fnArray, argsArray } = await page.getOperatorList({
    annotationMode: AnnotationMode.DISABLE,
  });
  const lines: Rect[] = [];
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  const stack: Matrix[] = [];
  const point = (x: number, y: number): number[] =>
    viewport.convertToViewportPoint(
      ctm[0] * x + ctm[2] * y + ctm[4],
      ctm[1] * x + ctm[3] * y + ctm[5],
    );
  const add = (r: Rect) => {
    if (r.width > 30 && r.height < 3) lines.push({ ...r, height: Math.max(r.height, 0.5) });
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args) as Matrix;
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (args[0]) ctm = Util.transform(ctm, args[0]) as Matrix;
    } else if (fn === OPS.constructPath) {
      const [paint, [data]] = args as [number, [Float32Array | null]];
      const stroke = STROKE_OPS.has(paint);
      const fill = FILL_OPS.has(paint);
      if (!data || (!stroke && !fill)) continue;
      walkPath(data, point, stroke, fill, add);
    }
  }
  return lines;
}

/** Walk DrawOPS (moveTo 0, lineTo 1, curveTo 2, quadraticCurveTo 3, closePath 4). */
function walkPath(
  data: Float32Array,
  point: (x: number, y: number) => number[],
  stroke: boolean,
  fill: boolean,
  add: (r: Rect) => void,
) {
  let sub: number[][] = [];
  let cur: number[] | undefined;
  const flush = () => {
    if (fill && sub.length > 1) add(bbox(sub));
    sub = [];
  };
  for (let k = 0; k < data.length;) {
    const op = data[k++];
    if (op === 0) {
      flush();
      cur = point(data[k], data[k + 1]);
      sub.push(cur);
      k += 2;
    } else if (op === 1) {
      const p = point(data[k], data[k + 1]);
      if (stroke && cur && Math.abs(p[1] - cur[1]) < 1) add(bbox([cur, p]));
      cur = p;
      sub.push(p);
      k += 2;
    } else if (op === 2 || op === 3) {
      const n = op === 2 ? 6 : 4;
      cur = point(data[k + n - 2], data[k + n - 1]);
      sub.push(cur);
      k += n;
    } else if (op === 4) {
      if (stroke && cur && sub[0] && Math.abs(sub[0][1] - cur[1]) < 1) add(bbox([cur, sub[0]]));
      flush();
    } else break; // unknown op: bail rather than misread the buffer
  }
  flush();
}

function bbox(pts: number[][]): Rect {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

const FIELD_TYPES: Record<string, FormFieldInfo['type']> = { Tx: 'text', Sig: 'signature' };

async function extractFormFields(
  page: PDFPageProxy,
  viewport: PageViewport,
  index: number,
): Promise<FormFieldInfo[]> {
  const annotations = await page.getAnnotations();
  return annotations
    .filter((a) => a.subtype === 'Widget' && a.fieldName && Array.isArray(a.rect))
    .map((a) => {
      const [x1, y1, x2, y2] = a.rect as number[];
      const type = a.fieldType === 'Btn' && a.checkBox ? 'checkbox' : FIELD_TYPES[a.fieldType];
      return {
        name: a.fieldName as string,
        page: index,
        rect: toRect(viewport, [
          [x1, y1],
          [x2, y2],
        ]),
        type: type ?? 'other',
      };
    });
}

export async function loadDocument(file: File): Promise<LoadedDoc> {
  let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(bytes);
  if (!kind) throw new Error(`"${file.name}" is not a PDF, PNG or JPEG file.`);
  if (kind !== 'pdf') bytes = await imageToPdf(bytes, kind);
  else {
    // pdf-lib (used for export) cannot write encrypted PDFs, so reject them up front.
    try {
      await PDFDocument.load(bytes, { updateMetadata: false });
    } catch (e) {
      if (/encrypt/i.test(String(e))) {
        throw new Error(
          `"${file.name}" is password protected. Remove the protection and try again.`,
          { cause: e },
        );
      }
    }
  }

  // pdf.js may transfer (detach) the buffer it is given, so hand it a copy.
  const task = getDocument({ data: bytes.slice() });
  let pdf: PDFDocumentProxy;
  try {
    pdf = await task.promise;
  } catch (e) {
    void task.destroy();
    const msg =
      (e as Error)?.name === 'PasswordException'
        ? `"${file.name}" is password protected. Remove the protection and try again.`
        : `Could not read "${file.name}". The file may be damaged.`;
    throw new Error(msg, { cause: e });
  }

  const proxies: PDFPageProxy[] = [];
  const pages: PageInfo[] = [];
  const formFields: FormFieldInfo[] = [];
  for (let index = 0; index < pdf.numPages; index++) {
    const page = await pdf.getPage(index + 1);
    proxies.push(page);
    const viewport = page.getViewport({ scale: 1 });
    const [textItems, lines, fields] = await Promise.all([
      extractText(page, viewport),
      extractLines(page, viewport).catch(() => []),
      extractFormFields(page, viewport, index).catch(() => []),
    ]);
    pages.push({ index, width: viewport.width, height: viewport.height, textItems, lines });
    formFields.push(...fields);
  }

  return {
    name: file.name,
    bytes,
    pages,
    formFields,
    async renderPage(pageIndex, scale) {
      const page = proxies[pageIndex];
      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: scale * dpr });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${(viewport.width / dpr).toFixed(2)}px`;
      canvas.style.height = `${(viewport.height / dpr).toFixed(2)}px`;
      // ENABLE draws form widgets' appearance streams, so existing values show without a form layer.
      await page.render({ canvas, viewport, annotationMode: AnnotationMode.ENABLE }).promise;
      return canvas;
    },
    destroy() {
      void task.destroy();
    },
  };
}
