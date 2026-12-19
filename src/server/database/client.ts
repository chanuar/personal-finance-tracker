import 'server-only';

import { drizzle } from 'drizzle-orm/better-sqlite3';

export function openDatabase(path: string) {
  const db = drizzle(path);
  db.$client.pragma('foreign_keys = ON');
  return db;
}

export function hasFinancialSchema(db: ReturnType<typeof openDatabase>) {
  return !!db.$client
    .prepare("SELECT 1 FROM pragma_table_info('transactions') WHERE name = 'category_cleared'")
    .get();
}
