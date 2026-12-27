import 'server-only';

import { inArray, sql } from 'drizzle-orm';
import { digest, type Database } from './banking/consent';
import { transactionSources, transactions } from './database/schema';

type Candidate = {
  id: number;
  account: number;
  sourceKey: string;
  statement: number;
  target: number;
};

export function pendingSources(tx: Pick<Database, 'all'>, month: string, currency: string) {
  const rows = tx.all<Candidate>(sql`
  select s.id, s.account_id as account, s.source_key as sourceKey, s.statement_id is not null as statement, t.id as target
  from ${transactionSources} s join ${transactions} t
    on s.account_id=t.account_id and s.booking_date=t.booking_date
    and s.currency=t.currency and s.amount_minor=t.amount_minor
  where s.transaction_id is null and s.status='booked' and t.status='booked'
    and substr(s.booking_date,1,7)=${month} and s.currency=${currency}
    and not exists (
      select 1 from ${transactionSources} used where used.transaction_id=t.id and
        ((s.statement_id is not null and used.statement_id is not null) or
         (s.connection_id is not null and used.connection_id is not null
           and substr(used.source_key,1,4)=substr(s.source_key,1,4)))
    )
  order by s.id,t.id
 `);
  const groups = Map.groupBy(rows, (row) => row.account + '/' + row.sourceKey);
  return Array.from(groups.values(), (group) => {
    const ids = [...new Set(group.map((row) => row.id))];
    const targets = [...new Set(group.map((row) => row.target))];
    return {
      ref: digest(JSON.stringify([ids, targets])),
      ids,
      targets,
      statement: !!group[0]!.statement,
      ordinal: group[0]!.statement
        ? Number(group[0]!.sourceKey.split('/')[1]) || undefined
        : undefined,
    };
  });
}

export function assignSource(
  tx: Pick<Database, 'all' | 'update'>,
  month: string,
  currency: string,
  ref: string,
  target: number,
) {
  const source = pendingSources(tx, month, currency).find((s) => s.ref === ref);
  if (!source?.targets.includes(target)) return false;
  tx.update(transactionSources)
    .set({ transactionId: target })
    .where(inArray(transactionSources.id, source.ids))
    .run();
  return true;
}
