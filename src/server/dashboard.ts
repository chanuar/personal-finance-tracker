import 'server-only';

import { sql } from 'drizzle-orm';
import { digest } from './banking/consent';
import type { openDatabase } from './database/client';
import { accounts, banks, transactions, transactionLinks } from './database/schema';
import { monthlyEntries, summarize } from './monthly-summary';
import { linkTransactions, transferSuggestions, unlinkTransactions } from './transaction-links';

type Database = ReturnType<typeof openDatabase>;
type Entry = ReturnType<typeof monthlyEntries>[number];

const reference = (entry: Entry) => digest(JSON.stringify(entry));
const topUps = (db: Pick<Database, 'all'>) =>
  transferSuggestions(db).filter((p) => p.reason === 'top-up' && !p.ambiguous);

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
    const history = new Map([[month, entries]]);
    function purchase(target: number, date: string) {
      const period = date.slice(0, 7);
      if (!history.has(period)) history.set(period, monthlyEntries(tx, period));
      const other = history.get(period)!.find((e) => e.id === target)!;
      return { ref: reference(other), name: title(other), bank: other.bank, date: other.date };
    }
    const suggestions = new Map<number, ReturnType<typeof purchase>>();
    if (entries.some((e) => e.bank === 'Revolut' && e.income > 0)) {
      for (const { creditId, debitId } of topUps(tx)) {
        if (!positions.has(creditId)) continue;
        const other = tx.get<{ date: string }>(
          sql`select booking_date as date from ${transactions} where id=${debitId}`,
        )!;
        suggestions.set(creditId, purchase(debitId, other.date));
      }
    }
    const rows = entries.map((entry, index) => {
      const { amountMinor, bank, date, kind, bizum, allocated, flow, income, spend, category } =
        entry;
      return {
        index,
        ref: reference(entry),
        topUp: suggestions.get(entry.id),
        name: suggestions.has(entry.id)
          ? 'Recarga de Revolut'
          : entry.bizum && entry.amountMinor > 0 && entry.allocated > 0
            ? 'Bizum · Reembolso'
            : title(entry),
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
        category:
          category ??
          (bizum && amountMinor > 0 && allocated === amountMinor
            ? 'Reembolso'
            : kind === 'expense'
              ? 'Sin categoría'
              : labels[kind]),
        links: links
          .filter((l) => l.source === entry.id)
          .map(({ target, bank, date, amount }) => ({
            purchase: entry.bizum && amount < 0 ? purchase(target, date) : undefined,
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

export type LinkEdit = {
  action: 'reimburse' | 'unlink' | 'top-up';
  month: string;
  credit: string;
  purchaseMonth: string;
  debit: string;
  amount: number;
};

export function editLink(db: Database, edit: LinkEdit) {
  return db.transaction((tx) => {
    const credits = monthlyEntries(tx, edit.month);
    const debits =
      edit.month === edit.purchaseMonth ? credits : monthlyEntries(tx, edit.purchaseMonth);
    const credit = credits.find((e) => reference(e) === edit.credit);
    const debit = debits.find((e) => reference(e) === edit.debit);
    const amountMinor = edit.amount;
    if (
      !credit ||
      !debit ||
      credit.currency !== debit.currency ||
      credit.kind !== 'income' ||
      credit.amountMinor <= 0 ||
      debit.amountMinor >= 0 ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0
    )
      return false;
    const debitId = debit.id,
      creditId = credit.id;
    if (edit.action === 'top-up') {
      if (
        amountMinor !== credit.amountMinor ||
        !topUps(tx).some((p) => p.debitId === debitId && p.creditId === creditId)
      )
        return false;
      linkTransactions(tx, [{ debitId, creditId, amountMinor, kind: 'transfer' }]);
      return true;
    }
    if (!credit.bizum) return false;
    const existing = tx.get<{
      amount: number;
    }>(sql`select amount_minor as amount from ${transactionLinks}
      where debit_id=${debitId} and credit_id=${creditId} and kind='reimbursement'`);
    if (edit.action === 'unlink')
      return existing?.amount === amountMinor && unlinkTransactions(tx, debitId, creditId) === 1;
    if (
      edit.action !== 'reimburse' ||
      existing ||
      debit.kind !== 'expense' ||
      amountMinor > debit.spend ||
      amountMinor > credit.income
    )
      return false;
    linkTransactions(tx, [{ debitId, creditId, amountMinor, kind: 'reimbursement' }]);
    return true;
  });
}
