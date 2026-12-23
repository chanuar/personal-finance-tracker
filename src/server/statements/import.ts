import 'server-only';

import { and, between, eq, isNotNull } from 'drizzle-orm';
import type { openDatabase } from '../database/client.ts';
import { accounts, banks, statementImports, transactionSources } from '../database/schema.ts';
import { reconcile } from '../database/reconcile.ts';
import type { readStatement } from './pdf.ts';
import { StatementError } from './trade-republic.ts';

type Statement = Awaited<ReturnType<typeof readStatement>>;

function conflict(): never {
  throw new StatementError(
    'El periodo se solapa con datos distintos. Revisa los extractos antes de importar.',
  );
}

export function importStatement(
  db: Pick<ReturnType<typeof openDatabase>, 'transaction'>,
  statement: Statement,
) {
  return db.transaction(
    (tx) => {
      const bank = { country: 'ES', name: 'Trade Republic' };
      tx.insert(banks).values(bank).onConflictDoNothing().run();
      const { id: bankId } = tx
        .select()
        .from(banks)
        .where(and(eq(banks.country, bank.country), eq(banks.name, bank.name)))
        .get()!;
      const currency = 'EUR';
      const { fileHash, ibanHash, start, end, rows } = statement;
      tx.insert(accounts)
        .values({ bankId, currency, ibanHash, name: bank.name })
        .onConflictDoNothing()
        .run();
      const { id: accountId } = tx
        .select()
        .from(accounts)
        .where(
          and(
            eq(accounts.bankId, bankId),
            eq(accounts.ibanHash, ibanHash),
            eq(accounts.currency, currency),
          ),
        )
        .get()!;
      const openingMinor = rows[0]!.balanceMinor - rows[0]!.amountMinor;
      const closingMinor = rows.at(-1)!.balanceMinor;
      const imported = tx
        .insert(statementImports)
        .values({
          accountId,
          fileHash,
          importedAt: new Date(),
          startDate: start,
          endDate: end,
          openingMinor,
          closingMinor,
        })
        .onConflictDoNothing()
        .returning()
        .get();
      if (!imported) return { duplicate: true, created: 0, matched: 0 };

      const previous = tx
        .select()
        .from(transactionSources)
        .where(
          and(
            eq(transactionSources.accountId, accountId),
            isNotNull(transactionSources.statementId),
            between(transactionSources.bookingDate, start, end),
          ),
        )
        .all();
      const periods = tx
        .select()
        .from(statementImports)
        .where(eq(statementImports.accountId, accountId))
        .all();
      for (const period of periods) {
        const { startDate, endDate } = period;
        if (
          !startDate ||
          !endDate ||
          period.id === imported.id ||
          endDate < start ||
          startDate > end
        )
          continue;
        const count = rows.filter(
          (r) => r.bookingDate >= startDate && r.bookingDate <= endDate,
        ).length;
        if (count !== previous.filter((s) => s.statementId === period.id).length) conflict();
        if (
          !count &&
          (startDate < start
            ? period.closingMinor !== openingMinor
            : closingMinor !== period.openingMinor)
        )
          conflict();
      }
      const known = new Map<string, (typeof previous)[number]>();
      for (const source of previous) {
        const other = known.get(source.sourceKey);
        if (other && other.transactionId !== source.transactionId) conflict();
        known.set(source.sourceKey, source);
      }
      const link = reconcile(tx, accountId, rows, false);
      let pending = 0;
      let previousDay = '',
        ordinal = 0,
        created = 0;
      for (const { bookingDate, description, amountMinor, balanceMinor } of rows) {
        ordinal = previousDay === bookingDate ? ordinal + 1 : 1;
        previousDay = bookingDate;
        const sourceKey = [bookingDate, ordinal, balanceMinor].join('/');
        const prior = known.get(sourceKey);
        if (
          prior &&
          (prior.amountMinor !== amountMinor ||
            prior.description?.replace(/\s+/gu, '') !== description.replace(/\s+/gu, ''))
        )
          conflict();
        const entry = {
          accountId,
          currency,
          bookingDate,
          amountMinor,
          description,
          status: 'booked',
        } as const;
        const result = prior ? { id: prior.transactionId, created: false } : link(entry);
        const transactionId = result.id;
        if (result.created) created++;
        if (transactionId === null) pending++;
        tx.insert(transactionSources)
          .values({ ...entry, transactionId, statementId: imported.id, sourceKey })
          .run();
        known.delete(sourceKey);
      }
      if (known.size) conflict();
      return {
        duplicate: false,
        created,
        matched: rows.length - created - pending,
        ...(pending ? { pending } : {}),
      };
    },
    { behavior: 'immediate' },
  );
}
