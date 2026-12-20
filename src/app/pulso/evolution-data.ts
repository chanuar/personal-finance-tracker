import type { EvolutionMonth } from '../../server/dashboard';

export const monthIndex = (key: string) => Number(key.slice(0, 4)) * 12 + Number(key.slice(5)) - 1;

export function calendar<T extends { month: string }>(
  history: T[],
  selected: string,
  duration: number,
) {
  const latest = monthIndex(history.at(-1)!.month);
  const current = monthIndex(selected);
  const last = latest - current >= duration ? current : latest;
  const first = Math.max(monthIndex(history[0]!.month), last - duration + 1);
  const lookup = new Map(history.map((row) => [monthIndex(row.month), row]));
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const index = first + i;
    const month = Math.floor(index / 12) + '-' + String((index % 12) + 1).padStart(2, '0');
    return { month, row: lookup.get(index) };
  });
}

export type Pair = [string, number, number];
export function categoryPairs(a: EvolutionMonth, b: EvolutionMonth) {
  const categories = new Map<string, Pair>();
  for (const [side, row] of [a, b].entries()) {
    for (const { category, amountMinor } of row.spendingByCategory) {
      const key = category ?? 'Sin categoría';
      const pair: Pair = categories.get(key) ?? [key, 0, 0];
      pair[side + 1] = amountMinor;
      categories.set(key, pair);
    }
  }
  const difference = ([, x, y]: Pair) => Math.abs(y - x);
  return [...categories.values()]
    .filter(([, x, y]) => x || y)
    .sort((a, b) => difference(b) - difference(a));
}

export function moveMonth(
  history: EvolutionMonth[],
  a: EvolutionMonth,
  b: EvolutionMonth,
  first: boolean,
  direction: number,
) {
  if (history.length === 2) return [b.month, a.month] as const;
  const candidates = history.filter((row) => row !== (first ? b : a));
  const next =
    (candidates.indexOf(first ? a : b) + direction + candidates.length) % candidates.length;
  const nextMonth = candidates[next]!.month;
  return first ? ([nextMonth, b.month] as const) : ([a.month, nextMonth] as const);
}
