import 'server-only';

import { and, between, eq, isNotNull } from 'drizzle-orm';
import type { openDatabase } from '../database/client.ts';
import {
  accounts,
  banks,
  statementImports,
  transactions,
  transactionSources,
} from '../database/schema.ts';
import type { readStatement } from './pdf.ts';
import { StatementError } from './trade-republic.ts';

type Statement = Awaited<ReturnType<typeof readStatement>>;

function conflict(): never {
  throw new StatementError(
    'El periodo se solapa con datos distintos. Revisa los extractos antes de importar.',
  );
}

export function importStatement(db: ReturnType<typeof openDatabase>, statement: Statement) {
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
      const imported = tx
        .insert(statementImports)
        .values({ accountId, fileHash, importedAt: new Date() })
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
      const known = new Map<string, (typeof previous)[number]>();
      for (const source of previous) {
        const other = known.get(source.sourceKey);
        if (!source.transactionId || (other && other.transactionId !== source.transactionId))
          conflict();
        known.set(source.sourceKey, source);
      }
      let previousDay = '',
        ordinal = 0,
        created = 0;
      for (const { bookingDate, description, amountMinor, balanceMinor } of rows) {
        ordinal = previousDay === bookingDate ? ordinal + 1 : 1;
        previousDay = bookingDate;
        const sourceKey = [bookingDate, ordinal, balanceMinor].join('/');
        const prior = known.get(sourceKey);
        if (prior && (prior.amountMinor !== amountMinor || prior.description !== description))
          conflict();
        const entry = {
          accountId,
          currency,
          bookingDate,
          amountMinor,
          description,
          status: 'booked',
        } as const;
        const transactionId =
          prior?.transactionId ??
          tx.insert(transactions).values(entry).returning({ id: transactions.id }).get().id;
        if (!prior) created++;
        tx.insert(transactionSources)
          .values({ ...entry, transactionId, statementId: imported.id, sourceKey })
          .run();
        known.delete(sourceKey);
      }
      if (known.size) conflict();
      return { duplicate: false, created, matched: rows.length - created };
    },
    { behavior: 'immediate' },
  );
}
