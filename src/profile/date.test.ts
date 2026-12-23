import { describe, expect, it } from 'vitest';
import { formatDate } from './date';

describe('formatDate', () => {
  const d = new Date(2026, 0, 5);
  it.each([
    ['YYYY-MM-DD', '2026-01-05'],
    ['DD/MM/YYYY', '05/01/2026'],
    ['MM/DD/YYYY', '01/05/2026'],
    ['DD MMM YYYY', '05 Jan 2026'],
  ])('%s', (fmt, expected) => expect(formatDate(d, fmt)).toBe(expected));
});
