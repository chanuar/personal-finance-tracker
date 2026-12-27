import { sql } from 'drizzle-orm';
import {
  type AnySQLiteColumn,
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

const minorUnits = (column: AnySQLiteColumn) =>
  sql`typeof(${column}) = 'integer' and ${column} between -9007199254740991 and 9007199254740991`;

const calendarDate = (column: AnySQLiteColumn) => sql`date(${column}, '+0 days') is ${column}`;

export const banks = sqliteTable(
  'banks',
  {
    id: integer().primaryKey(),
    name: text().notNull(),
    country: text().notNull(),
  },
  (t) => [
    unique().on(t.country, t.name),
    check('bank_country', sql`${t.country} glob '[A-Z][A-Z]'`),
  ],
);

export const consentAttempts = sqliteTable('consent_attempts', {
  stateHash: text('state_hash').primaryKey(),
  bank: text().notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
});

export const connections = sqliteTable(
  'connections',
  {
    id: integer().primaryKey(),
    bankId: integer('bank_id')
      .notNull()
      .references(() => banks.id),
    validUntil: integer('valid_until', { mode: 'timestamp_ms' }).notNull(),
    revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
    sessionId: text('session_id').unique(),
    attemptedAt: integer('attempted_at', { mode: 'timestamp_ms' }),
    syncedAt: integer('synced_at', { mode: 'timestamp_ms' }),
  },
  (t) => [unique().on(t.id, t.bankId)],
);

export const accounts = sqliteTable(
  'accounts',
  {
    id: integer().primaryKey(),
    bankId: integer('bank_id')
      .notNull()
      .references(() => banks.id),
    name: text().notNull(),
    currency: text().notNull(),
    ibanHash: text('iban_hash'),
    providerHash: text('provider_hash'),
    historyFrom: text('history_from'),
  },
  (t) => [
    unique().on(t.id, t.bankId),
    unique().on(t.id, t.currency),
    unique().on(t.bankId, t.currency, t.ibanHash),
    unique().on(t.bankId, t.currency, t.providerHash),
    check('account_currency', sql`${t.currency} glob '[A-Z][A-Z][A-Z]'`),
  ],
);

export const accountConnections = sqliteTable(
  'account_connections',
  {
    accountId: integer('account_id').notNull(),
    connectionId: integer('connection_id').notNull(),
    bankId: integer('bank_id').notNull(),
    providerAccountId: text('provider_account_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.connectionId] }),
    unique().on(t.connectionId, t.providerAccountId),
    foreignKey({
      columns: [t.accountId, t.bankId],
      foreignColumns: [accounts.id, accounts.bankId],
    }),
    foreignKey({
      columns: [t.connectionId, t.bankId],
      foreignColumns: [connections.id, connections.bankId],
    }),
  ],
);

export const balances = sqliteTable(
  'balances',
  {
    accountId: integer('account_id').notNull(),
    currency: text().notNull(),
    kind: text().notNull(),
    capturedAt: integer('captured_at', { mode: 'timestamp_ms' }).notNull(),
    referenceDate: text('reference_date'),
    amountMinor: integer('amount_minor').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.accountId, t.capturedAt, t.kind] }),
    foreignKey({
      columns: [t.accountId, t.currency],
      foreignColumns: [accounts.id, accounts.currency],
    }),
    check('balance_minor_units', minorUnits(t.amountMinor)),
  ],
);

export const categories = sqliteTable('categories', {
  id: integer().primaryKey(),
  name: text().notNull().unique(),
  color: text(),
});

export const subscriptions = sqliteTable(
  'subscriptions',
  {
    id: integer().primaryKey(),
    name: text().notNull(),
    currency: text().notNull(),
    amountMinor: integer('amount_minor').notNull(),
    months: integer().notNull(),
    anchor: text().notNull(),
    source: text().unique(),
    state: text({ enum: ['active', 'archived', 'dismissed'] }).notNull(),
  },
  (t) => [
    check('subscription_name', sql`length(trim(${t.name})) between 1 and 80`),
    check('subscription_currency', sql`${t.currency} glob '[A-Z][A-Z][A-Z]'`),
    check('subscription_price', sql`${minorUnits(t.amountMinor)} and ${t.amountMinor} > 0`),
    check('subscription_period', sql`${t.months} in (1,3,6,12)`),
    check('subscription_date', calendarDate(t.anchor)),
    check('subscription_state', sql`${t.state} in ('active','archived','dismissed')`),
  ],
);

export const merchantRules = sqliteTable('merchant_rules', {
  merchant: text().primaryKey(),
  afterId: integer('after_id').notNull().default(0),
  categoryId: integer('category_id')
    .notNull()
    .references(() => categories.id),
});

export const statementImports = sqliteTable(
  'statement_imports',
  {
    id: integer().primaryKey(),
    accountId: integer('account_id')
      .notNull()
      .references(() => accounts.id),
    fileHash: text('file_hash').notNull(),
    importedAt: integer('imported_at', { mode: 'timestamp_ms' }).notNull(),
    startDate: text('start_date'),
    endDate: text('end_date'),
    openingMinor: integer('opening_minor'),
    closingMinor: integer('closing_minor'),
  },
  (t) => [
    unique().on(t.accountId, t.fileHash),
    unique().on(t.id, t.accountId),
    check(
      'statement_sha256',
      sql`length(${t.fileHash}) = 64 and ${t.fileHash} not glob '*[^a-f0-9]*'`,
    ),
  ],
);

function postingFields() {
  return {
    accountId: integer('account_id').notNull(),
    currency: text().notNull(),
    amountMinor: integer('amount_minor').notNull(),
    bookingDate: text('booking_date'),
    operationDate: text('operation_date'),
    status: text({ enum: ['pending', 'booked', 'cancelled'] }).notNull(),
    description: text(),
    counterparty: text(),
  };
}

function postingChecks(t: Record<keyof ReturnType<typeof postingFields>, AnySQLiteColumn>) {
  return [
    check('minor_units', minorUnits(t.amountMinor)),
    check('posting_status', sql`${t.status} in ('pending','booked','cancelled')`),
    check('booking_date', calendarDate(t.bookingDate)),
    check('operation_date', calendarDate(t.operationDate)),
    check(
      'posting_date',
      sql`${t.bookingDate} is not null or (${t.status} <> 'booked' and ${t.operationDate} is not null)`,
    ),
  ];
}

export const transactions = sqliteTable(
  'transactions',
  {
    id: integer().primaryKey(),
    ...postingFields(),
    categoryId: integer('category_id').references(() => categories.id),
    kindOverride: text('kind_override', {
      enum: ['expense', 'income', 'investment', 'financing', 'refund', 'interest', 'transfer'],
    }),
    categoryOrigin: text('category_origin', { enum: ['manual', 'rule'] }),
    categoryCleared: integer('category_cleared', { mode: 'boolean' }).notNull().default(false),
    bizumConfirmed: integer('bizum_confirmed', { mode: 'boolean' }).notNull().default(false),
    note: text(),
  },
  (t) => [
    ...postingChecks(t),
    unique().on(t.id, t.accountId, t.currency),
    foreignKey({
      columns: [t.accountId, t.currency],
      foreignColumns: [accounts.id, accounts.currency],
    }),
    check(
      'category_origin',
      sql`(${t.categoryId} is null and ${t.categoryOrigin} is null) or
    (${t.categoryId} is not null and ${t.categoryOrigin} is not null and ${t.categoryOrigin} in ('manual','rule'))`,
    ),
    index('account_history').on(t.accountId, t.bookingDate),
  ],
);

export const transactionSources = sqliteTable(
  'transaction_sources',
  {
    id: integer().primaryKey(),
    ...postingFields(),
    transactionId: integer('transaction_id'),
    connectionId: integer('connection_id'),
    statementId: integer('statement_id'),
    sourceKey: text('source_key').notNull(),
    bankCode: text('bank_code'),
  },
  (t) => [
    ...postingChecks(t),
    foreignKey({
      columns: [t.accountId, t.currency],
      foreignColumns: [accounts.id, accounts.currency],
    }),
    foreignKey({
      columns: [t.transactionId, t.accountId, t.currency],
      foreignColumns: [transactions.id, transactions.accountId, transactions.currency],
    }),
    foreignKey({
      columns: [t.accountId, t.connectionId],
      foreignColumns: [accountConnections.accountId, accountConnections.connectionId],
    }),
    foreignKey({
      columns: [t.statementId, t.accountId],
      foreignColumns: [statementImports.id, statementImports.accountId],
    }),
    check('one_source', sql`(${t.connectionId} is null) <> (${t.statementId} is null)`),
    check('source_key', sql`length(trim(${t.sourceKey})) > 0`),
    unique().on(t.statementId, t.sourceKey),
    uniqueIndex('bank_movement')
      .on(t.accountId, t.sourceKey)
      .where(sql`${t.connectionId} is not null`),
    index('movement_sources').on(t.transactionId),
  ],
);

export const transactionLinks = sqliteTable(
  'transaction_links',
  {
    debitId: integer('debit_id')
      .notNull()
      .references(() => transactions.id),
    creditId: integer('credit_id')
      .notNull()
      .references(() => transactions.id),
    kind: text({ enum: ['transfer', 'reimbursement'] }).notNull(),
    amountMinor: integer('amount_minor').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.debitId, t.creditId] }),
    index('credit_links').on(t.creditId),
    check('distinct_movements', sql`${t.debitId} <> ${t.creditId}`),
    check('link_kind', sql`${t.kind} in ('transfer','reimbursement')`),
    check('link_amount', sql`${minorUnits(t.amountMinor)} and ${t.amountMinor} > 0`),
  ],
);

export const transactionLinkNotes = sqliteTable(
  'transaction_link_notes',
  {
    debitId: integer('debit_id').notNull(),
    creditId: integer('credit_id').notNull(),
    note: text().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.debitId, t.creditId] }),
    foreignKey({
      columns: [t.debitId, t.creditId],
      foreignColumns: [transactionLinks.debitId, transactionLinks.creditId],
    }).onDelete('cascade'),
    check('link_note_length', sql`length(trim(${t.note})) between 1 and 300`),
  ],
);
