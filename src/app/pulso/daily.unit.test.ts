import { expect, test } from 'vitest';
import { daily, scale } from './daily';

test('spans the calendar including leap days and empty months', () => {
  expect(daily('2024-02', [])).toHaveLength(29);
  expect(daily('2026-02', [])).toHaveLength(28);
  expect(daily('2026-04', []).at(-1)).toEqual({ variable: 0, spend: 0, flow: 0 });
});

test('keeps bars and line points within the same signed scale', () => {
  for (const values of [
    [0, 0],
    [1, -1],
    [0, -5000],
    [123456789, 0, -99887766],
  ]) {
    const { ticks, points, zero } = scale(values);
    expect(ticks.length).toBeLessThanOrEqual(6);
    expect(ticks[0]).toBeLessThanOrEqual(Math.min(...values));
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(...values));
    points.forEach(({ y }, i) => {
      expect(y).toBeGreaterThanOrEqual(-1e-10);
      expect(y).toBeLessThanOrEqual(100 + 1e-10);
      if (!values[i]) expect(y).toBeCloseTo(100 - zero);
    });
  }
});
