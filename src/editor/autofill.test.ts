import { describe, expect, it } from 'vitest';
import { buildAutofill, suggestionToPlacement } from './autofill';
import { baselineOffset } from '../export/geometry';
import type { DetectedField, FieldKind, Profile } from '../types';

const field = (
  kind: FieldKind,
  rect = { x: 100, y: 200, width: 200, height: 20 },
): DetectedField => ({
  id: kind,
  kind,
  page: 0,
  rect,
  label: kind,
  confidence: 1,
});

const profile = (values: Profile['values'], extra: Partial<Profile> = {}): Profile => ({
  id: 'p',
  name: 'Me',
  values,
  signatures: [],
  customPresets: [],
  dateFormat: 'DD/MM/YYYY',
  ...extra,
});

const today = new Date(2026, 0, 5);
const valueOf = (kind: FieldKind, p: Profile | null) =>
  buildAutofill([field(kind)], p, today)[0].value;

describe('buildAutofill', () => {
  it('fills text kinds from profile values', () => {
    expect(valueOf('email', profile({ email: 'a@b.c' }))).toEqual({ type: 'text', text: 'a@b.c' });
    expect(valueOf('phone', profile({}))).toBeNull();
  });

  it('derives full name, first/last and initials from each other', () => {
    const p = profile({ firstName: 'Jane', lastName: 'van Wyk' });
    expect(valueOf('fullName', p)).toEqual({ type: 'text', text: 'Jane van Wyk' });
    expect(valueOf('initialsText', p)).toEqual({ type: 'text', text: 'JVW' });
    const q = profile({ fullName: 'Jane Doe' });
    expect(valueOf('firstName', q)).toEqual({ type: 'text', text: 'Jane' });
    expect(valueOf('lastName', q)).toEqual({ type: 'text', text: 'Doe' });
    expect(valueOf('lastName', profile({ fullName: 'Cher' }))).toBeNull();
  });

  it('formats the date even without a profile', () => {
    expect(valueOf('date', null)).toEqual({ type: 'text', text: '2026-01-05' });
    expect(valueOf('date', profile({}))).toEqual({ type: 'text', text: '05/01/2026' });
  });

  it('uses the first saved signature of the matching kind', () => {
    const p = profile(
      {},
      {
        signatures: [
          { id: '1', kind: 'initials', dataUrl: 'data:i' },
          { id: '2', kind: 'signature', dataUrl: 'data:s1' },
          { id: '3', kind: 'signature', dataUrl: 'data:s2' },
        ],
      },
    );
    expect(valueOf('signature', p)).toEqual({ type: 'image', dataUrl: 'data:s1' });
    expect(valueOf('initials', p)).toEqual({ type: 'image', dataUrl: 'data:i' });
    expect(valueOf('signature', null)).toBeNull();
  });

  it('never fills unclassified text blanks', () => {
    expect(valueOf('text', profile({ fullName: 'X' }))).toBeNull();
  });
});

describe('suggestionToPlacement', () => {
  it('returns null without a value', () => {
    expect(suggestionToPlacement({ field: field('email'), value: null })).toBeNull();
  });

  it('sizes text to the field and sits the baseline on the line', () => {
    const p = suggestionToPlacement({
      field: field('email'),
      value: { type: 'text', text: 'Jane' },
    })!;
    expect(p.type).toBe('text');
    if (p.type !== 'text') return;
    expect(p.fontSize).toBe(12);
    const baseline = p.rect.y + baselineOffset(p.rect.height, p.fontSize);
    expect(baseline).toBeLessThanOrEqual(220);
    expect(baseline).toBeGreaterThan(216);
    expect(p.rect.x).toBe(100);
  });

  it('shrinks font for small or narrow fields', () => {
    const small = suggestionToPlacement({
      field: field('email', { x: 0, y: 0, width: 300, height: 10 }),
      value: { type: 'text', text: 'x' },
    })!;
    expect(small.type === 'text' && small.fontSize).toBe(7.5);
    const narrow = suggestionToPlacement({
      field: field('email', { x: 0, y: 0, width: 50, height: 20 }),
      value: { type: 'text', text: 'a-very-long-email@example.com' },
    })!;
    expect(narrow.type === 'text' && narrow.fontSize).toBe(6);
  });

  it('fits images bottom-aligned, with or without known size', () => {
    const s = {
      field: field('signature', { x: 0, y: 0, width: 200, height: 40 }),
      value: { type: 'image' as const, dataUrl: 'd' },
    };
    expect(suggestionToPlacement(s)!.rect).toEqual({ x: 0, y: 0, width: 120, height: 40 });
    expect(suggestionToPlacement(s, { width: 400, height: 50 })!.rect).toEqual({
      x: 0,
      y: 15,
      width: 200,
      height: 25,
    });
  });

  it('centres a square check', () => {
    const s = {
      field: field('text', { x: 0, y: 0, width: 20, height: 10 }),
      value: { type: 'check' as const },
    };
    expect(suggestionToPlacement(s)!.rect).toEqual({ x: 5, y: 0, width: 10, height: 10 });
  });
});
