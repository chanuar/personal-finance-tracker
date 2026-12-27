import { expect, test, vi } from 'vitest';
import { recurringCategories, type Charge } from './recurrence';

vi.mock('server-only', () => ({}));

function series(...dates: string[]): Charge[] {
  return dates.map((date, index) => ({
    id: index + 1,
    date,
    accountId: 1,
    currency: 'EUR',
    kind: 'financing',
    payee: 'EXAMPLE LENDER',
    amountMinor: -8500,
    manualCategory: index < 2 ? 'Equipo' : null,
    blocked: false,
  }));
}

test('learns from two manual payments and keeps the original due day across short months', () => {
  const rows = series('2023-12-31', '2024-01-31', '2024-02-29', '2024-04-03', '2024-04-30');
  expect([...recurringCategories(rows.reverse())]).toEqual([
    [3, 'Equipo'],
    [4, 'Equipo'],
    [5, 'Equipo'],
  ]);
});

test('accepts early and late bookings without sliding the next window', () => {
  const rows = series('2025-01-10', '2025-02-07', '2025-03-13', '2025-04-14', '2025-05-10');
  expect([...recurringCategories(rows)]).toEqual([[3, 'Equipo']]);
});

test.each([
  { accountId: 2 },
  { currency: 'USD' },
  { kind: 'expense' as const },
  { payee: 'OTHER LENDER' },
  { amountMinor: -8501 },
  { date: '2025-04-10' },
  { blocked: true },
])('leaves a changed or ineligible payment alone %o', (change) => {
  const rows = series('2025-01-10', '2025-02-10', '2025-03-10');
  Object.assign(rows[2]!, change);
  expect(recurringCategories(rows).size).toBe(0);
});

test('requires a pair of consistent decisions and restarts after a correction', () => {
  const rows = series('2025-01-10', '2025-02-10', '2025-03-10', '2025-04-10', '2025-05-10');
  rows[1]!.manualCategory = null;
  expect(recurringCategories(rows).size).toBe(0);
  rows[1]!.manualCategory = 'Trabajo';
  expect(recurringCategories(rows).size).toBe(0);
  rows[2]!.manualCategory = 'Trabajo';
  rows[4]!.blocked = true;
  expect([...recurringCategories(rows)]).toEqual([[4, 'Trabajo']]);
});

test('rejects both sides of an ambiguous window and stops after a missing payment', () => {
  const rows = series('2025-01-10', '2025-02-10', '2025-03-07', '2025-03-13', '2025-04-10');
  expect(recurringCategories(rows).size).toBe(0);
  expect(recurringCategories(rows.filter((r) => !r.date.startsWith('2025-03'))).size).toBe(0);
});
