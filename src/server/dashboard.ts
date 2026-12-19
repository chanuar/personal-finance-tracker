import 'server-only';

import { sql } from 'drizzle-orm';
import type { openDatabase } from './database/client';
import { accounts, banks, transactions, transactionLinks } from './database/schema';
import { monthlyEntries, summarize } from './monthly-summary';

type Database = ReturnType<typeof openDatabase>;
type Entry = ReturnType<typeof monthlyEntries>[number];

const labels = {
  transfer: 'Traspaso propio',
  financing: 'Financiación',
  investment: 'Inversión',
  income: 'Ingreso',
  interest: 'Intereses',
  refund: 'Devolución',
  expense: 'Cargo sin descripción',
};

function title(entry: Entry) {
  if (entry.kind === 'transfer') return labels.transfer;
  if (entry.bizum) return entry.amountMinor > 0 ? 'Bizum recibido' : 'Bizum enviado';
  const merchant = entry.merchant
    .replace(/\b[A-Z]{2}\s*\d{2}(?:\s*[A-Z0-9]){11,30}\b/g, '')
    .replace(/(?:\d\s*){4,}/g, '')
    .trim();
  if (merchant)
    return merchant
      .slice(0, 70)
      .toLowerCase()
      .replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
  return entry.category || labels[entry.kind];
}

export function dashboard(db: Database, requestedMonth?: string, requestedCurrency?: string) {
  return db.transaction((tx) => {
    const periods = tx.all<{ month: string; currency: string }>(sql`
      select distinct substr(booking_date,1,7) as month, currency from ${transactions}
      where status='booked' order by month desc, currency
    `);
    const currencies = [...new Set(periods.map((p) => p.currency))];
    const currency = requestedCurrency ?? (currencies.includes('EUR') ? 'EUR' : currencies[0]);
    const months = periods.filter((p) => p.currency === currency).map((p) => p.month);
    const month = requestedMonth ?? months[0];
    if (!month || !currency || !months.includes(month)) return null;
    const entries = monthlyEntries(tx, month)
      .filter((e) => e.currency === currency)
      .reverse();
    const [totals] = summarize(entries);
    if (!totals) return null;
    const links = tx.all<{
      source: number;
      target: number;
      bank: string;
      date: string;
      amount: number;
    }>(sql`
      select t.id as source, other.id as target, b.name as bank, other.booking_date as date,
        case when t.id=l.debit_id then l.amount_minor else -l.amount_minor end as amount
      from ${transactions} t join ${transactionLinks} l on t.id in (l.debit_id,l.credit_id)
      join ${transactions} other on other.id=case when t.id=l.debit_id then l.credit_id else l.debit_id end
      join ${accounts} a on a.id=other.account_id join ${banks} b on b.id=a.bank_id
      where substr(t.booking_date,1,7)=${month} and t.currency=${currency}
    `);
    const positions = new Map(entries.map((e, i) => [e.id, i]));
    const rows = entries.map((entry, index) => {
      const { amountMinor, bank, date, kind, bizum, allocated, flow, income, spend, category } =
        entry;
      return {
        index,
        name: title(entry),
        amount: amountMinor,
        bank,
        date,
        kind,
        bizum,
        allocated,
        flow,
        income,
        spend,
        variable: /^(casa|vivienda|alquiler|hipoteca)$/i.test(category ?? '') ? 0 : spend,
        category: category ?? (kind === 'expense' ? 'Sin categoría' : labels[kind]),
        links: links
          .filter((l) => l.source === entry.id)
          .map(({ target, bank, date, amount }) => ({
            index: positions.get(target) ?? null,
            bank,
            date,
            amount,
          })),
      };
    });
    return { months, month, currencies, currency, rows, totals };
  });
}

export type Report = NonNullable<ReturnType<typeof dashboard>>;
