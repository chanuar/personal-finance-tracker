import 'server-only';

import { drizzle } from 'drizzle-orm/better-sqlite3';

export function openDatabase(path: string) {
  const db = drizzle(path);
  db.$client.pragma('foreign_keys = ON');
  return db;
}

export function hasFinancialSchema(db: ReturnType<typeof openDatabase>) {
  return !!db.$client
    .prepare(
      `
      SELECT 1
      WHERE EXISTS (SELECT 1 FROM pragma_table_info('transactions') WHERE name = 'bizum_confirmed')
        AND EXISTS (SELECT 1 FROM pragma_table_info('subscriptions') WHERE name = 'anchor')
        AND (SELECT count(*) FROM pragma_table_info('statement_imports')
             WHERE name IN ('start_date', 'end_date', 'opening_minor', 'closing_minor')) = 4
        AND EXISTS (SELECT 1 FROM pragma_table_info('balances') WHERE name = 'reference_date')
        AND EXISTS (SELECT 1 FROM pragma_table_info('accounts') WHERE name = 'history_from')
    `,
    )
    .get();
}
