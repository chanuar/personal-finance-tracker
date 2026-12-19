import type { Report } from '../../server/dashboard';

export type Row = Report['rows'][number];
export type Metric = 'variable' | 'spend' | 'flow';

export function daily(month: string, rows: Row[]) {
  const [year, number] = month.split('-').map(Number);
  const length = new Date(year!, number!, 0).getDate();
  const days = Array.from({ length }, () => ({ variable: 0, spend: 0, flow: 0 }));
  for (const row of rows) {
    const day = days[Number(row.date.slice(-2)) - 1]!;
    day.variable += row.variable;
    day.spend += row.spend;
    day.flow += row.flow;
  }
  return days;
}

export function scale(values: number[]) {
  const high = Math.max(0, ...values),
    low = -Math.min(0, ...values);
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, high, low) / 4));
  const step = [1, 1.5, 2, 2.5, 3, 5, 7.5, 10, 20]
    .map((v) => Math.max(1, Math.ceil(v * unit)))
    .find((v) => Math.ceil(high / v) + Math.ceil(low / v) <= 5)!;
  const down = Math.ceil(low / step);
  const count = Math.max(1, Math.ceil(high / step) + down);
  const zero = (100 * down) / count;
  const ticks = Array.from({ length: count + 1 }, (_, i) => (i - down) * step);
  const points = values.map((v, i) => ({
    x: ((i + 0.5) * 1000) / values.length,
    y: 100 - zero - (100 * v) / (step * count),
  }));
  return { ticks, zero, points };
}
