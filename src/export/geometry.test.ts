import { describe, expect, it } from 'vitest';
import { sanitizeText, signedFilename, toPdfPoint } from './geometry';

const box = { x: 0, y: 0, width: 600, height: 800 };

describe('toPdfPoint', () => {
  it('flips y for unrotated pages', () => {
    expect(toPdfPoint(10, 20, box, 0)).toEqual({ x: 10, y: 780 });
  });
  it('honours CropBox offset', () => {
    expect(toPdfPoint(0, 0, { x: 5, y: 7, width: 100, height: 50 }, 0)).toEqual({ x: 5, y: 57 });
  });
  it('maps the displayed top-left corner for each rotation', () => {
    expect(toPdfPoint(0, 0, box, 90)).toEqual({ x: 0, y: 0 });
    expect(toPdfPoint(0, 0, box, 180)).toEqual({ x: 600, y: 0 });
    expect(toPdfPoint(0, 0, box, 270)).toEqual({ x: 600, y: 800 });
    expect(toPdfPoint(0, 0, box, -90)).toEqual({ x: 600, y: 800 });
  });
});

describe('sanitizeText', () => {
  const ascii = new Set(Array.from({ length: 95 }, (_, i) => i + 32));
  it('keeps supported text', () => expect(sanitizeText('Jo Doe', ascii)).toBe('Jo Doe'));
  it('strips accents and replaces the rest', () => {
    expect(sanitizeText('Zoë 李', ascii)).toBe('Zoe ?');
  });
  it('flattens newlines', () => expect(sanitizeText('a\nb', ascii)).toBe('a b'));
});

describe('signedFilename', () => {
  it('derives names', () => {
    expect(signedFilename('contract.pdf', 'pdf')).toBe('contract-signed.pdf');
    expect(signedFilename('a.b.png', 'png', '-p2')).toBe('a.b-signed-p2.png');
    expect(signedFilename('noext', 'docx')).toBe('noext-signed.docx');
    expect(signedFilename('', 'pdf')).toBe('document-signed.pdf');
  });
});
