import 'server-only';

import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull, lte, max, or } from 'drizzle-orm';
import type { openDatabase } from '../database/client';
import {
  accountConnections,
  accounts,
  banks,
  connections,
  consentAttempts,
} from '../database/schema';
import { bankNames, identifier, list, record, requireValid, type BankingClient } from './client';

export type Database = ReturnType<typeof openDatabase>;
export const origin = 'https://localhost:3000';
export const lifetime = 600;
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export function latest(db: Pick<Database, 'select'>, bank: string) {
  return db
    .select({ connection: connections })
    .from(connections)
    .innerJoin(banks, eq(banks.id, connections.bankId))
    .where(and(eq(banks.name, bank), eq(banks.country, 'ES')))
    .orderBy(desc(connections.id))
    .limit(1)
    .get()?.connection;
}

export function lastSync(
  db: Pick<Database, 'select'>,
  connection: NonNullable<ReturnType<typeof latest>>,
) {
  return (
    connection.syncedAt ??
    db
      .select({ last: max(connections.syncedAt) })
      .from(connections)
      .where(eq(connections.bankId, connection.bankId))
      .get()?.last ??
    null
  );
}

export function active(connection: ReturnType<typeof latest>) {
  return (
    !!connection?.sessionId && !connection.revokedAt && connection.validUntil.getTime() > Date.now()
  );
}

export async function begin(db: Database, client: BankingClient, bank: string) {
  requireValid(bankNames.includes(bank) && !active(latest(db, bank)));
  const secret = randomBytes(32).toString('hex');
  const state = digest(secret);
  const url = await client.authorize(bank, state);
  db.delete(consentAttempts).where(lte(consentAttempts.expiresAt, new Date())).run();
  db.insert(consentAttempts)
    .values({ bank, stateHash: digest(state), expiresAt: new Date(Date.now() + lifetime * 1000) })
    .run();
  return { url, secret };
}

function save(db: Database, bank: string, session: Record<string, unknown>, sessionId: string) {
  const aspsp = record(session.aspsp);
  const access = record(session.access);
  requireValid(aspsp.name === bank && aspsp.country === 'ES' && session.psu_type === 'personal');
  requireValid(
    access.balances === true &&
      access.transactions === true &&
      typeof access.valid_until === 'string',
  );
  const validUntil = new Date(access.valid_until);
  const authorized = list(session.accounts);
  requireValid(validUntil.getTime() > Date.now() && authorized.length);
  db.transaction(
    (tx) => {
      requireValid(!active(latest(db, bank)));
      tx.insert(banks).values({ name: bank, country: 'ES' }).onConflictDoNothing().run();
      const bankId = tx
        .select()
        .from(banks)
        .where(and(eq(banks.name, bank), eq(banks.country, 'ES')))
        .get()!.id;
      const connectionId = tx
        .insert(connections)
        .values({ bankId, validUntil, sessionId })
        .returning()
        .get().id;
      for (const item of authorized) {
        const { currency, identification_hash: identity } = item;
        requireValid(typeof currency === 'string' && /^[A-Z]{3}$/.test(currency));
        const raw = item.account_id == null ? null : record(item.account_id).iban;
        const iban = typeof raw === 'string' ? raw.replace(/\s/g, '').toUpperCase() : '';
        requireValid(!iban || /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban));
        const ibanHash = iban ? digest(iban) : null;
        const providerHash = typeof identity === 'string' && identity ? digest(identity) : null;
        requireValid(
          (providerHash || ibanHash) &&
            (bank !== 'Trade Republic' || currency !== 'EUR' || ibanHash),
        );
        const matches = tx
          .select()
          .from(accounts)
          .where(
            and(
              eq(accounts.bankId, bankId),
              eq(accounts.currency, currency),
              or(
                ibanHash ? eq(accounts.ibanHash, ibanHash) : undefined,
                providerHash ? eq(accounts.providerHash, providerHash) : undefined,
              ),
            ),
          )
          .all();
        const prior = matches[0];
        requireValid(
          matches.length <= 1 && (!prior?.ibanHash || !ibanHash || prior.ibanHash === ibanHash),
        );
        const accountId =
          prior?.id ??
          tx
            .insert(accounts)
            .values({ bankId, name: bank, currency, ibanHash, providerHash })
            .returning()
            .get().id;
        if (prior)
          tx.update(accounts)
            .set({
              providerHash: providerHash ?? prior.providerHash,
              ibanHash: ibanHash ?? prior.ibanHash,
            })
            .where(eq(accounts.id, accountId))
            .run();
        tx.insert(accountConnections)
          .values({ accountId, bankId, connectionId, providerAccountId: identifier(item.uid) })
          .run();
      }
    },
    { behavior: 'immediate' },
  );
}

export async function complete(
  db: Database,
  client: BankingClient,
  callback: string,
  secret: string,
) {
  const url = new URL(callback);
  const params = url.searchParams;
  requireValid(
    url.origin === origin &&
      url.pathname === '/callback' &&
      !url.hash &&
      !url.username &&
      !url.password,
  );
  const state = params.get('state');
  requireValid(secret && state && params.getAll('state').length === 1 && state === digest(secret));
  const code = params.get('code');
  requireValid(params.has('error') || (code && params.getAll('code').length === 1));
  const attempt = db
    .delete(consentAttempts)
    .where(
      and(eq(consentAttempts.stateHash, digest(state)), gt(consentAttempts.expiresAt, new Date())),
    )
    .returning()
    .get();
  requireValid(attempt && code && !params.has('error'));
  const session = await client.exchange(code);
  const sessionId = identifier(session.session_id);
  try {
    save(db, attempt.bank, session, sessionId);
  } catch (error) {
    await client.revoke(sessionId);
    throw error;
  }
}

export function closeLocal(db: Database, id: number) {
  db.update(connections)
    .set({ revokedAt: new Date(), sessionId: null })
    .where(and(eq(connections.id, id), isNull(connections.revokedAt)))
    .run();
}

export async function disconnect(db: Database, client: BankingClient, bank: string) {
  const connection = latest(db, bank);
  requireValid(connection?.sessionId && active(connection));
  await client.revoke(connection.sessionId);
  closeLocal(db, connection.id);
}
