import 'server-only';

import { drizzle } from 'drizzle-orm/better-sqlite3';

export function openDatabase(path: string) {
  const db = drizzle(path);
  db.$client.pragma('foreign_keys = ON');
  return db;
}
