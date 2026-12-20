import { expect, test } from 'vitest';
import type { EvolutionMonth } from '../../server/dashboard';
import { calendar, categoryPairs, moveMonth } from './evolution-data';

function month(key: string): EvolutionMonth {
  return {
    month: key,
    incomeMinor: 0,
    expensesMinor: 0,
    savingsMinor: 0,
    cashFlowMinor: 0,
    spendingByCategory: [],
  };
}

test('keeps missing calendar months distinct from a recorded zero across years', () => {
  const december = month('2024-12'),
    february = month('2025-02');
  const history = [month('2024-05'), december, february];
  expect(calendar(history, february.month, 3)).toEqual([
    { month: december.month, row: december },
    { month: '2025-01', row: undefined },
    { month: february.month, row: february },
  ]);
  expect(calendar(history, '2024-05', 3)).toHaveLength(1);
});

test('cycles only through recorded alternatives and swaps a two-month history', () => {
  const a = month('2024-10'),
    b = month('2025-01'),
    c = month('2025-02'),
    d = month('2025-09');
  const history = [a, b, c, d];
  expect(moveMonth(history, b, c, true, 1)).toEqual([d.month, c.month]);
  expect(moveMonth(history, a, b, false, -1)).toEqual([a.month, d.month]);
  expect(moveMonth([a, b], a, b, false, 1)).toEqual([b.month, a.month]);
});

test('aligns categories present on only one side and sorts by absolute change including refunds', () => {
  const a = month('2024-12'),
    b = month('2025-01');
  a.spendingByCategory = [
    { category: 'Café', amountMinor: 400 },
    { category: 'Casa', amountMinor: 57000 },
  ];
  b.spendingByCategory = [
    { category: 'Casa', amountMinor: 57000 },
    { category: 'Viajes', amountMinor: -850 },
  ];
  expect(categoryPairs(a, b)).toEqual([
    ['Viajes', 0, -850],
    ['Café', 400, 0],
    ['Casa', 57000, 57000],
  ]);
});
