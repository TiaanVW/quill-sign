import { describe, expect, it } from 'vitest';
import { inkBounds, whiteToAlpha } from './signature-pad';

/** 3x2 RGBA image from [r,g,b,a] pixels. */
const img = (...px: number[][]) => new Uint8ClampedArray(px.flat());

describe('image helpers', () => {
  it('finds the ink bounding box', () => {
    const t = [0, 0, 0, 0];
    const ink = [0, 0, 0, 255];
    expect(inkBounds(img(t, t, t, t, ink, ink), 3, 2)).toEqual({ x: 1, y: 1, width: 2, height: 1 });
    expect(inkBounds(img(t, t, t, t, t, t), 3, 2)).toBeNull();
  });

  it('makes near-white transparent and keeps ink', () => {
    const data = img([255, 255, 255, 255], [240, 238, 245, 255], [20, 30, 120, 255]);
    whiteToAlpha(data);
    expect([data[3], data[7], data[11]]).toEqual([0, 0, 255]);
  });
});
