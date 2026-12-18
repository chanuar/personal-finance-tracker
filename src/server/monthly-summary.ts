import 'server-only';

import { sql } from 'drizzle-orm';
import type { openDatabase } from './database/client';
import { transactions, transactionLinks } from './database/schema';

export function monthlySummary(db: ReturnType<typeof openDatabase>, month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Invalid month');

  const start = month + '-01';
  const totals = db.all<{ currency: string; incomeMinor: number; expensesMinor: number }>(sql`
    select t.currency,
      sum(case when t.amount_minor > 0 then t.amount_minor - coalesce((
        select sum(amount_minor) from ${transactionLinks} where credit_id = t.id
      ), 0) else 0 end) as incomeMinor,
      sum(case when t.amount_minor < 0 then -t.amount_minor - coalesce((
        select sum(amount_minor) from ${transactionLinks} where debit_id = t.id
      ), 0) else 0 end) as expensesMinor
    from ${transactions} t
    where t.status = 'booked' and t.booking_date >= ${start}
      and t.booking_date < date(${start}, '+1 month')
    group by t.currency
    order by t.currency
  `);

  return totals.map(({ currency, incomeMinor, expensesMinor }) => {
    if (!Number.isSafeInteger(incomeMinor) || !Number.isSafeInteger(expensesMinor))
      throw new RangeError('Monthly total exceeds safe integer precision');
    return { currency, incomeMinor, expensesMinor, savingsMinor: incomeMinor - expensesMinor };
  });
}
