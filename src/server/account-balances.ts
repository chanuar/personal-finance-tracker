import 'server-only';

import { sql } from 'drizzle-orm';
import type { openDatabase } from './database/client';
import { accounts, balances, banks, transactionSources } from './database/schema';

type Snapshot = {
  amount: number;
  date: string;
  source: 'statement' | 'booked' | 'available' | 'bank' | 'mixed';
};

export function accountBalances(
  db: Pick<ReturnType<typeof openDatabase>, 'all'>,
  currency: string,
) {
  const members = db.all<{ id: number; bank: string }>(sql`
    select a.id, b.name bank from ${accounts} a join ${banks} b on a.bank_id=b.id
    where a.currency=${currency} order by b.name
  `);
  const history = new Map(members.map(({ id }) => [id, new Map<string, Snapshot>()]));
  const statements = db.all<{ id: number; key: string; date: string }>(sql`
    select distinct account_id id, source_key as key, booking_date date from ${transactionSources}
    where currency=${currency} and statement_id is not null and status='booked'
    order by date, cast(substr(source_key,12) as integer)
  `);
  for (const { id, key, date } of statements) {
    const parts = /^(\d{4}-\d{2}-\d{2})\/[1-9]\d*\/(-?\d+)$/.exec(key);
    if (!parts || parts[1] !== date || !Number.isSafeInteger(Number(parts[2]))) continue;
    history.get(id)!.set(date.slice(0, 7), { date, amount: Number(parts[2]), source: 'statement' });
  }
  const snapshots = db.all<{ id: number; date: string; amount: number; kind: string }>(sql`
    select account_id id, date(captured_at/1000,'unixepoch','localtime') date, amount_minor amount, kind
    from ${balances} where currency=${currency} and kind in ('ITAV','CLAV','CLBD','ITBD','OTHR')
    order by captured_at, case kind when 'ITBD' then 4 when 'CLBD' then 3
      when 'ITAV' then 2 when 'CLAV' then 1 else 0 end
  `);
  for (const { id, date, amount, kind } of snapshots) {
    const records = history.get(id)!;
    const month = date.slice(0, 7);
    if ((records.get(month)?.date ?? '') > date) continue;
    const source = kind === 'OTHR' ? 'bank' : kind.endsWith('AV') ? 'available' : 'booked';
    records.set(month, { date, amount, source });
  }
  return Array.from(
    Map.groupBy(members, (a) => a.bank),
    ([bank, group]) => {
      const series: Record<string, Snapshot> = {};
      for (const month of history.get(group[0]!.id)!.keys()) {
        const points = group.map(({ id }) => history.get(id)!.get(month));
        if (!points.every((point) => point !== undefined)) continue;
        const amount = points.reduce((sum, p) => sum + p.amount, 0);
        if (!Number.isSafeInteger(amount)) throw new RangeError('Balance exceeds safe precision');
        const date = points.map((p) => p.date).sort()[0]!;
        const source = points.every((p) => p.source === points[0]!.source)
          ? points[0]!.source
          : 'mixed';
        series[month] = { amount, date, source };
      }
      return { bank, series };
    },
  );
}
