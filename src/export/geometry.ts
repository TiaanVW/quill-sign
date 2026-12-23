/** Pure helpers shared by the exporter, editor and autofill. */

/** Text placement line box height as a multiple of font size. */
export const TEXT_LINE_HEIGHT = 1.3;

/**
 * Distance from the top of a text placement's rect to the text baseline.
 * Matches the editor, which renders text in Helvetica/Arial with
 * `line-height: rect.height` (the glyph box is vertically centred in the line).
 */
export function baselineOffset(height: number, fontSize: number): number {
  return height / 2 + 0.35 * fontSize;
}

/** Check mark polyline in a unit box, top-left origin. */
export const CHECK_POINTS: [number, number][] = [
  [0.15, 0.55],
  [0.4, 0.8],
  [0.85, 0.2],
];

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Map a point from the displayed page (top-left origin, after /Rotate is
 * applied, as pdf.js shows it) to PDF user space (bottom-left origin).
 * `box` is the unrotated CropBox, `rotation` the page /Rotate (0/90/180/270).
 */
export function toPdfPoint(
  u: number,
  v: number,
  box: Box,
  rotation: number,
): { x: number; y: number } {
  const r = ((rotation % 360) + 360) % 360;
  const { x, y, width: w, height: h } = box;
  if (r === 90) return { x: x + v, y: y + u };
  if (r === 180) return { x: x + w - u, y: y + v };
  if (r === 270) return { x: x + w - v, y: y + h - u };
  return { x: x + u, y: y + h - v };
}

/**
 * Replace characters a WinAnsi font cannot draw: try stripping accents
 * (NFKD), otherwise substitute '?'. Newlines/tabs become spaces.
 */
export function sanitizeText(text: string, supported: Set<number>): string {
  let out = '';
  for (const ch of text.replace(/[\r\n\t]+/g, ' ')) {
    if (supported.has(ch.codePointAt(0)!)) {
      out += ch;
      continue;
    }
    const base = ch.normalize('NFKD').replace(/\p{M}/gu, '');
    out += base && [...base].every((c) => supported.has(c.codePointAt(0)!)) ? base : '?';
  }
  return out;
}

/** `contract.pdf` + `-signed`, `.png` -> `contract-signed.png`. */
export function signedFilename(original: string, ext: string, suffix = ''): string {
  const stem = original.replace(/\.[^./\\]+$/, '') || 'document';
  return `${stem}-signed${suffix}.${ext}`;
}
