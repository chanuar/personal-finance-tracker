import { expect, test, vi } from 'vitest';
import { nextCharge, validPlan } from './subscriptions';

vi.mock('server-only', () => ({}));

test.each([
  ['2024-01-31', 1, '2024-02-01', '2024-02-29'],
  ['2024-01-31', 1, '2024-03-01', '2024-03-31'],
  ['2024-02-29', 12, '2025-02-28', '2025-02-28'],
  ['2024-11-30', 3, '2025-03-01', '2025-05-30'],
  ['2026-03-18', 6, '2025-09-19', '2026-03-18'],
])('projects %s every %i months as of %s', (anchor, months, today, expected) => {
  expect(nextCharge({ anchor, months }, today)).toBe(expected);
});

test('rejects invalid charges, calendar rollovers and unsupported intervals', () => {
  const plan = { name: 'Service', amountMinor: 1000, anchor: '2025-01-01', months: 1 };
  for (const patch of [
    { amountMinor: 0 },
    { amountMinor: 1.55 },
    { name: ' ' },
    { months: 2 },
    { anchor: '2025-02-29' },
  ])
    expect(validPlan({ ...plan, ...patch })).toBe(false);
});
