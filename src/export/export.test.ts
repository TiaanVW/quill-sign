// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type { LoadedDoc, Placement } from '../types';

vi.mock('../pdf/load', () => ({ loadDocument: vi.fn() }));
const { exportDocument } = await import('./export');

// 1x1 transparent PNG
const PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function mockDoc(): Promise<LoadedDoc> {
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 800]);
  pdf.addPage([600, 800]).setRotation({ type: 'degrees', angle: 90 } as never);
  const form = pdf.getForm();
  form.createTextField('name').addToPage(pdf.getPage(0), { x: 50, y: 700, width: 200, height: 20 });
  form.getTextField('name').setText('Filled');
  return {
    name: 'contract.pdf',
    bytes: await pdf.save(),
    pages: [],
    formFields: [],
    renderPage: () => Promise.reject(new Error('unused')),
    destroy: () => {},
  };
}

describe('exportDocument pdf', () => {
  it('stamps text, images and checks and flattens the form', async () => {
    const placements: Placement[] = [
      {
        id: '1',
        page: 0,
        type: 'text',
        text: 'Zoë “Doe” 李',
        fontSize: 12,
        rect: { x: 50, y: 50, width: 100, height: 16 },
      },
      {
        id: '2',
        page: 1,
        type: 'image',
        dataUrl: PNG,
        rect: { x: 10, y: 10, width: 90, height: 30 },
      },
      { id: '3', page: 0, type: 'check', rect: { x: 10, y: 10, width: 12, height: 12 } },
    ];
    const [out] = await exportDocument(await mockDoc(), placements, 'pdf');
    expect(out.filename).toBe('contract-signed.pdf');
    const reparsed = await PDFDocument.load(new Uint8Array(await out.blob.arrayBuffer()));
    expect(reparsed.getPageCount()).toBe(2);
    expect(reparsed.getForm().getFields()).toHaveLength(0);
  });

  it('reports unreadable PDFs clearly', async () => {
    const doc = { ...(await mockDoc()), bytes: new Uint8Array([1, 2, 3]) };
    await expect(exportDocument(doc, [], 'pdf')).rejects.toThrow(/Could not open this PDF/);
  });
});
