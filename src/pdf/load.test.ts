// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { detectFields } from '../detect/detect';
import { GlobalWorkerOptions } from 'pdfjs-dist';
import { loadDocument } from './load';

// The modern pdf.js build needs newer JS than Node ships; use the legacy build here.
vi.mock('pdfjs-dist', () => import('pdfjs-dist/legacy/build/pdf.mjs'));
// Vite's `?url` gives a dev-server path; under Node point the fake worker at the real file.
GlobalWorkerOptions.workerSrc = new URL(
  '../../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url,
).href;

async function samplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Signature: ________________', { x: 50, y: 742, size: 12, font });
  page.drawText('Name:', { x: 50, y: 700, size: 12, font });
  page.drawText('Date', { x: 300, y: 585, size: 10, font });
  page.drawLine({ start: { x: 290, y: 600 }, end: { x: 450, y: 600 }, thickness: 1 });
  return doc.save();
}

describe('loadDocument', () => {
  it('extracts text, lines and detectable fields from a PDF', async () => {
    const bytes = await samplePdf();
    const doc = await loadDocument(new File([bytes.slice()], 'form.pdf'));
    try {
      const [page] = doc.pages;
      expect(page).toMatchObject({ width: 595, height: 842 });
      const sig = page.textItems.find((t) => t.str.startsWith('Signature'));
      // Baseline at y=742 from the bottom -> 100 from the top.
      expect(sig!.rect.y + sig!.rect.height).toBeCloseTo(100, 0);
      expect(page.lines).toHaveLength(1);
      expect(page.lines[0].x).toBeCloseTo(290, 0);
      expect(page.lines[0].y).toBeCloseTo(242, 0);

      const kinds = detectFields(doc).map((f) => f.kind);
      expect(kinds).toEqual(['signature', 'fullName', 'date']);
      expect(doc.bytes.byteLength).toBe(bytes.byteLength);
    } finally {
      doc.destroy();
    }
  });

  it('turns an image into a one-page PDF', async () => {
    // 1x1 transparent PNG.
    const png = Uint8Array.from(
      atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      ),
      (c) => c.charCodeAt(0),
    );
    const doc = await loadDocument(new File([png], 'dot.png'));
    expect(doc.pages).toHaveLength(1);
    expect(doc.pages[0].width).toBeCloseTo(1);
    doc.destroy();
  });

  it('rejects unsupported files', async () => {
    await expect(loadDocument(new File(['hello'], 'a.txt'))).rejects.toThrow(/not a PDF/);
  });
});
