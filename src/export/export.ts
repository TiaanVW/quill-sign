import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { loadDocument } from '../pdf/load';
import type { ExportFormat, LoadedDoc, Placement } from '../types';
import { CHECK_POINTS, baselineOffset, sanitizeText, signedFilename, toPdfPoint } from './geometry';

export interface ExportedFile {
  blob: Blob;
  filename: string;
}

const RASTER_SCALE = 2;
const INK = rgb(0, 0, 0);

export async function exportDocument(
  doc: LoadedDoc,
  placements: Placement[],
  format: ExportFormat,
): Promise<ExportedFile[]> {
  const pdfBytes = await buildSignedPdf(doc.bytes, placements);
  if (format === 'pdf') {
    return [{ blob: pdfBlob(pdfBytes), filename: signedFilename(doc.name, 'pdf') }];
  }
  const pages = await rasterize(pdfBytes, format === 'jpg' ? 'jpg' : 'png');
  if (format === 'docx') {
    return [{ blob: await buildDocx(pages), filename: signedFilename(doc.name, 'docx') }];
  }
  return pages.map((p, i) => ({
    blob: p.blob,
    filename: signedFilename(doc.name, format, pages.length > 1 ? `-p${i + 1}` : ''),
  }));
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  // Revoke later: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Stamp placements onto the PDF and flatten any form so the output is final. */
export async function buildSignedPdf(
  bytes: Uint8Array,
  placements: Placement[],
): Promise<Uint8Array> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes);
  } catch (err) {
    throw new Error(
      `Could not open this PDF for export (it may be encrypted or damaged): ${(err as Error).message}`,
    );
  }

  try {
    pdf.getForm().flatten();
  } catch (err) {
    console.warn('Form flatten failed; exporting without flattening', err);
  }

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const charset = new Set(font.getCharacterSet());
  const pages = pdf.getPages();
  for (const p of placements) {
    const page = pages[p.page];
    if (page) await stamp(pdf, page, p, font, charset);
  }
  return pdf.save();
}

async function stamp(
  pdf: PDFDocument,
  page: PDFPage,
  p: Placement,
  font: PDFFont,
  charset: Set<number>,
): Promise<void> {
  const box = page.getCropBox();
  const rotation = page.getRotation().angle;
  const at = (u: number, v: number) => toPdfPoint(u, v, box, rotation);
  const { x, y, width, height } = p.rect;

  if (p.type === 'text') {
    const text = sanitizeText(p.text, charset);
    if (!text.trim()) return;
    page.drawText(text, {
      ...at(x, y + baselineOffset(height, p.fontSize)),
      size: p.fontSize,
      font,
      color: INK,
      rotate: degrees(rotation),
    });
  } else if (p.type === 'image') {
    const img = p.dataUrl.startsWith('data:image/jpeg')
      ? await pdf.embedJpg(p.dataUrl)
      : await pdf.embedPng(p.dataUrl);
    page.drawImage(img, { ...at(x, y + height), width, height, rotate: degrees(rotation) });
  } else {
    const s = Math.min(width, height);
    const ox = x + (width - s) / 2;
    const oy = y + (height - s) / 2;
    const pts = CHECK_POINTS.map(([cx, cy]) => at(ox + cx * s, oy + cy * s));
    for (let i = 1; i < pts.length; i++) {
      page.drawLine({ start: pts[i - 1], end: pts[i], thickness: s * 0.12, color: INK });
    }
  }
}

interface RasterPage {
  blob: Blob;
  /** Size in PDF points. */
  width: number;
  height: number;
}

async function rasterize(pdfBytes: Uint8Array, type: 'png' | 'jpg'): Promise<RasterPage[]> {
  const file = new File([pdfBlob(pdfBytes)], 'x.pdf', { type: 'application/pdf' });
  const doc = await loadDocument(file);
  try {
    const out: RasterPage[] = [];
    for (const page of doc.pages) {
      const canvas = await doc.renderPage(page.index, RASTER_SCALE);
      out.push({ blob: await canvasBlob(canvas, type), width: page.width, height: page.height });
    }
    return out;
  } finally {
    doc.destroy();
  }
}

function canvasBlob(src: HTMLCanvasElement, type: 'png' | 'jpg'): Promise<Blob> {
  let canvas = src;
  if (type === 'jpg') {
    // JPEG has no alpha: paint on white so transparent areas are not black.
    canvas = Object.assign(document.createElement('canvas'), {
      width: src.width,
      height: src.height,
    });
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0);
  }
  const mime = type === 'jpg' ? 'image/jpeg' : 'image/png';
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas export failed'))), mime, 0.92),
  );
}

/** One section per page, page-sized, zero margins, the page image anchored at the page origin. */
async function buildDocx(pages: RasterPage[]): Promise<Blob> {
  // Loaded on demand: docx is large and most people export PDF.
  const {
    Document,
    HorizontalPositionRelativeFrom,
    ImageRun,
    Packer,
    Paragraph,
    VerticalPositionRelativeFrom,
  } = await import('docx');
  const sections = await Promise.all(
    pages.map(async (p) => ({
      properties: {
        page: {
          size: { width: Math.round(p.width * 20), height: Math.round(p.height * 20) },
          margin: { top: 0, right: 0, bottom: 0, left: 0, header: 0, footer: 0, gutter: 0 },
        },
      },
      children: [
        new Paragraph({
          children: [
            new ImageRun({
              type: 'png',
              data: new Uint8Array(await p.blob.arrayBuffer()),
              // docx wants 96-dpi pixels; 1pt = 96/72 px.
              transformation: { width: (p.width * 96) / 72, height: (p.height * 96) / 72 },
              floating: {
                horizontalPosition: { relative: HorizontalPositionRelativeFrom.PAGE, offset: 0 },
                verticalPosition: { relative: VerticalPositionRelativeFrom.PAGE, offset: 0 },
                behindDocument: true,
              },
            }),
          ],
        }),
      ],
    })),
  );
  return Packer.toBlob(new Document({ sections }));
}

function pdfBlob(bytes: Uint8Array): Blob {
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}
