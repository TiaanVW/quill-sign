import { describe, expect, it } from 'vitest';
import type { PageInfo, Rect, TextItem } from '../types';
import { classifyLabel, detectFields } from './detect';

/** Text item with top-left at (x, y), ~0.5em per char like Helvetica. */
const t = (str: string, x: number, y: number, size = 10): TextItem => ({
  str,
  rect: { x, y, width: str.length * size * 0.5, height: size },
});
const line = (x: number, y: number, width: number): Rect => ({ x, y, width, height: 1 });
const page = (textItems: TextItem[], lines: Rect[] = [], index = 0): PageInfo => ({
  index,
  width: 595,
  height: 842,
  textItems,
  lines,
});
const detect = (p: PageInfo) => detectFields({ pages: [p], formFields: [] });

describe('detectFields', () => {
  it('finds label and underscores in one text item', () => {
    const [f] = detect(page([t('Signature: ______________', 50, 100)]));
    expect(f.kind).toBe('signature');
    expect(f.label).toBe('Signature');
    // Blank starts after "Signature: " (11 of 25 chars) and the field sits on the baseline.
    expect(f.rect.x).toBeCloseTo(50 + 11 * 5);
    expect(f.rect.y + f.rect.height).toBeCloseTo(110);
    expect(f.rect.height).toBeGreaterThan(20);
    expect(f.confidence).toBeGreaterThan(0.8);
  });

  it('pairs a label with a separate underscore item', () => {
    const fields = detect(
      page([
        t('Full name:', 50, 100),
        t('____________', 110, 100),
        t('Email', 50, 130),
        t('__________', 90, 130),
      ]),
    );
    expect(fields.map((f) => f.kind)).toEqual(['fullName', 'email']);
    expect(fields[0].rect.x).toBe(110);
    expect(fields[0].id).toBe('0-0');
  });

  it('handles several label/blank pairs on one line', () => {
    const fields = detect(page([t('Name: __________  Date: ________', 50, 100)]));
    expect(fields.map((f) => f.kind)).toEqual(['fullName', 'date']);
  });

  it('finds a signature line with the label underneath', () => {
    const fields = detect(
      page(
        [t('Signature', 60, 205), t('Date', 300, 205)],
        [line(50, 200, 180), line(290, 200, 120)],
      ),
    );
    expect(fields.map((f) => f.kind)).toEqual(['signature', 'date']);
    const sig = fields[0];
    expect(sig.rect).toMatchObject({ x: 50, width: 180 });
    expect(sig.rect.y + sig.rect.height).toBeCloseTo(200.5);
  });

  it('uses a vector line to the right of the label', () => {
    const [f] = detect(page([t('Company', 50, 100)], [line(95, 109, 200)]));
    expect(f.kind).toBe('company');
    expect(f.rect.x).toBeGreaterThanOrEqual(95);
  });

  it('uses empty space after "Label:"', () => {
    const [f] = detect(page([t('Postal code:', 50, 100), t('Country:', 300, 100)]));
    expect(f.kind).toBe('postalCode');
    expect(f.rect.x + f.rect.width).toBeLessThan(300);
  });

  it('does not treat date of birth as today', () => {
    const fields = detect(
      page([t('Date of birth: __________', 50, 100), t('Name of the company: ________', 50, 130)]),
    );
    expect(fields.map((f) => f.kind)).toEqual(['text', 'company']);
  });

  it('understands Afrikaans labels', () => {
    const items = [
      ['Volle name:', 'fullName'],
      ['Van:', 'lastName'],
      ['Voorletters:', 'initialsText'],
      ['ID-nommer:', 'idNumber'],
      ['Selfoon:', 'phone'],
      ['Adres:', 'address'],
      ['Maatskappy:', 'company'],
      ['Datum:', 'date'],
      ['Handtekening:', 'signature'],
    ];
    const fields = detect(
      page(items.flatMap(([s], i) => [t(s, 50, 100 + i * 30), t('__________', 130, 100 + i * 30)])),
    );
    expect(fields.map((f) => f.kind)).toEqual(items.map(([, k]) => k));
  });

  it('classifies "Signed at" as a place, and ignores prose mentioning signature', () => {
    const fields = detect(
      page([
        t('By placing your signature on this document you agree to the terms above.', 50, 80),
        t('Thus done and signed at', 50, 100),
        t('__________', 170, 100),
      ]),
    );
    expect(fields).toHaveLength(1);
    expect(fields[0].kind).toBe('city');
  });

  it('keeps unlabelled blanks as low-confidence text, using a trailing caption', () => {
    const fields = detect(
      page([
        t('I,', 50, 100),
        t('______________', 62, 100),
        t('(full name)', 135, 100),
        t('agree that ______ is fine', 50, 130),
      ]),
    );
    expect(fields.map((f) => f.kind)).toEqual(['fullName', 'text']);
    expect(fields[1].confidence).toBeLessThan(0.5);
  });

  it('treats footer "Initials" as handwritten initials', () => {
    const [f] = detect(page([t('Initials: ______', 450, 800)]));
    expect(f.kind).toBe('initials');
  });

  it('classifies AcroForm fields by name and prefers them over text detection', () => {
    const fields = detectFields({
      pages: [page([t('First name(s): _____________', 50, 100)])],
      formFields: [
        {
          name: 'applicant_first_name[0]',
          page: 0,
          rect: { x: 125, y: 96, width: 70, height: 14 },
          type: 'text',
        },
        {
          name: 'Sig1',
          page: 0,
          rect: { x: 50, y: 300, width: 200, height: 40 },
          type: 'signature',
        },
        {
          name: 'emailAddress',
          page: 0,
          rect: { x: 50, y: 200, width: 200, height: 14 },
          type: 'text',
        },
        {
          name: 'agree',
          page: 0,
          rect: { x: 50, y: 250, width: 10, height: 10 },
          type: 'checkbox',
        },
        { name: 'dob', page: 0, rect: { x: 50, y: 150, width: 100, height: 14 }, type: 'text' },
      ],
    });
    expect(fields.map((f) => [f.kind, f.formFieldName])).toEqual([
      ['firstName', 'applicant_first_name[0]'],
      ['text', 'dob'],
      ['email', 'emailAddress'],
      ['signature', 'Sig1'],
    ]);
  });

  it('ignores table borders but keeps a lone empty line', () => {
    const fields = detect(
      page(
        [t('Item', 50, 90), t('Qty', 300, 90)],
        [line(40, 102, 500), line(40, 85, 300), line(300, 400, 150)],
      ),
    );
    expect(fields).toHaveLength(1);
    expect(fields[0]).toMatchObject({ kind: 'text', label: 'Blank' });
  });
});

describe('classifyLabel', () => {
  it.each([
    ['Tel/Cell:', 'phone'],
    ['City/Town', 'city'],
    ['Physical/Postal address', 'address'],
    ['ID/Passport no.', 'idNumber'],
    ['Name of signatory', 'fullName'],
    ['Signature of witness', 'signature'],
    ['Position', 'jobTitle'],
    ['E-mail address:', 'email'],
    ['3. Surname *', 'lastName'],
  ])('%s -> %s', (label, kind) => expect(classifyLabel(label)?.kind).toBe(kind));

  it('rejects sentences', () => {
    expect(classifyLabel('Please return the signed form to the address below')).toBeUndefined();
  });
});
