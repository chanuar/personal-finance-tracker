import 'server-only';

import { eq, sql } from 'drizzle-orm';
import { classify, exchangePattern, normalize, postingsWithDetails } from './classification';
import { recurringCategories, type Charge } from './recurrence';
import { isOwnTopUp, reviewTransfers } from './transaction-links';
import type { openDatabase } from './database/client';
import {
  accounts,
  banks,
  categories,
  merchantRules,
  transactions,
  transactionLinks,
  transactionSources,
} from './database/schema';

type Database = ReturnType<typeof openDatabase>;
type Entry = Pick<
  typeof transactions.$inferSelect,
  | 'id'
  | 'accountId'
  | 'currency'
  | 'amountMinor'
  | 'description'
  | 'counterparty'
  | 'note'
  | 'kindOverride'
  | 'categoryOrigin'
  | 'categoryCleared'
  | 'bizumConfirmed'
> & {
  date: string;
  bank: string;
  bankId: number;
  category: string | null;
  transfer: number;
  bankCode: string | null;
  possibleBizum: number;
  allocated: number;
};

function exchanges(rows: Entry[]) {
  const groups = new Map<string, Entry[]>();
  for (const row of rows) {
    if (
      row.bank !== 'Revolut' ||
      row.transfer ||
      row.allocated ||
      row.kindOverride ||
      row.categoryOrigin === 'manual' ||
      row.categoryCleared ||
      row.counterparty ||
      row.bizumConfirmed ||
      row.bankCode === 'bizum'
    )
      continue;
    const target = exchangePattern.exec(normalize(row.description))?.[1];
    if (!target || !row.amountMinor) continue;
    const incoming = row.amountMinor > 0;
    if (incoming !== (target === row.currency)) continue;
    const key = [row.bankId, row.date, target].join('/');
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const ids = new Set<number>();
  for (const group of groups.values()) {
    if (
      group.length === 2 &&
      group[0]!.currency !== group[1]!.currency &&
      group.some((r) => r.amountMinor > 0)
    )
      for (const row of group) ids.add(row.id);
  }
  return ids;
}

export function monthlyEntries(
  db: Pick<Database, 'transaction'>,
  month: string | null,
  review?: ReturnType<typeof reviewTransfers>,
) {
  if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
    throw new RangeError('Invalid month');
  const start = month && month + '-01';
  return db.transaction((tx) => {
    const saved = tx
      .select({
        merchant: merchantRules.merchant,
        name: categories.name,
        afterId: merchantRules.afterId,
      })
      .from(merchantRules)
      .innerJoin(categories, eq(categories.id, merchantRules.categoryId))
      .all();
    const preferences = new Map(saved.map((r) => [r.merchant, r]));
    const rows = tx.all<Entry>(sql`
      select t.id, t.account_id as accountId, t.currency, t.amount_minor as amountMinor, t.party as counterparty, t.bank_details as bankDescription, t.note,
        t.details as description, t.booking_date as date, b.name as bank, b.id as bankId,
        t.kind_override as kindOverride, c.name as category, t.category_origin as categoryOrigin,
        t.category_cleared as categoryCleared, t.bizum_confirmed as bizumConfirmed,
        t.bank_code as bankCode,
        (t.account_id,t.bank_code) in (
          select s.account_id,s.bank_code from ${transactionSources} s
          join ${transactions} known on known.id=s.transaction_id
          where s.bank_code is not null and s.amount_minor>0 and known.status='booked'
            and (known.bizum_confirmed or upper(s.description) like '%BIZUM%')
        ) as possibleBizum,
        exists (select 1 from ${transactionLinks} where kind = 'transfer'
          and (debit_id = t.id or credit_id = t.id)) as transfer,
        coalesce((select sum(amount_minor) from ${transactionLinks} where kind = 'reimbursement'
          and (debit_id = t.id or credit_id = t.id)), 0) as allocated
      from ${postingsWithDetails} t left join ${categories} c on t.category_id = c.id
      join ${accounts} a on a.id = t.account_id join ${banks} b on b.id = a.bank_id
      where t.status = 'booked' ${
        start
          ? sql`and ((t.booking_date >= ${start} and t.booking_date < date(${start}, '+1 month'))
            or (t.account_id, t.amount_minor) in (
              select account_id, amount_minor from ${transactions}
              where status='booked' and amount_minor<0 and category_origin='manual'
              group by account_id, amount_minor, category_id having count(*) >= 2
            ))`
          : sql``
      }
      order by t.currency, t.booking_date, t.id
    `);
    const converted = exchanges(rows);
    const { ownDebits, ownTransfers } = review ?? reviewTransfers(tx);
    const charges: Charge[] = [];
    const entries = rows.map((row) => {
      const { id, currency, amountMinor, allocated } = row;
      const { kind: inferred, bizum, merchant, suggestion } = classify(row);
      const manual = row.categoryCleared || row.categoryOrigin === 'manual';
      const topUp =
        !manual &&
        !row.kindOverride &&
        !allocated &&
        !bizum &&
        (ownDebits.has(id) || (amountMinor > 0 && isOwnTopUp(row.bank, row.description)));
      const exchange = converted.has(id);
      const ownTransfer =
        !manual && !row.kindOverride && !allocated && !bizum ? ownTransfers.get(id) : undefined;
      const kind =
        row.transfer || topUp || exchange || ownTransfer ? ('transfer' as const) : inferred;
      const possibleBizum = kind === 'income' && !bizum && !!row.possibleBizum;
      const flow = kind === 'transfer' ? 0 : amountMinor;
      const remaining = flow < 0 ? flow + allocated : flow - allocated;
      const rule = preferences.get(merchant);
      const preferred = rule && id > rule.afterId ? rule.name : null;
      if (!bizum && (kind === 'financing' || kind === 'expense') && amountMinor < 0) {
        const payee = kind === 'financing' ? normalize(row.counterparty) : merchant;
        if (payee)
          charges.push({
            id,
            date: row.date,
            accountId: row.accountId,
            currency,
            amountMinor,
            kind,
            payee,
            manualCategory: manual ? row.category : null,
            blocked:
              !!allocated || !!row.categoryCleared || (!manual && !!(row.category || preferred)),
          });
      }
      const category = row.categoryCleared ? null : (row.category ?? preferred ?? suggestion);
      return {
        id,
        currency,
        amountMinor,
        allocated,
        bizum,
        bizumConfirmed: !!row.bizumConfirmed,
        possibleBizum,
        person:
          (bizum || possibleBizum) && row.counterparty && !/[\d@\p{Cc}]/u.test(row.counterparty)
            ? row.counterparty.trim() || null
            : null,
        note: row.note,
        kind,
        topUp,
        exchange,
        ownTransfer,
        manualTransfer: row.kindOverride === 'transfer',
        canMarkTransfer:
          !row.kindOverride &&
          !allocated &&
          !bizum &&
          !possibleBizum &&
          (kind === 'expense' || kind === 'income') &&
          !!amountMinor,
        bank: row.bank,
        date: row.date,
        merchant,
        flow,
        income: kind === 'income' || kind === 'interest' ? remaining : 0,
        spend: kind === 'expense' || kind === 'financing' || kind === 'refund' ? -remaining : 0,
        recurring: false,
        category: kind === 'transfer' ? null : category,
        categoryOrigin: kind === 'transfer' ? null : manual ? 'manual' : category ? 'rule' : null,
      };
    });
    const recurring = recurringCategories(charges);
    const result = month ? entries.filter((entry) => entry.date.startsWith(month)) : entries;
    for (const entry of result) {
      const category = recurring.get(entry.id);
      if (category) {
        entry.category = category;
        entry.categoryOrigin = 'rule';
        entry.recurring = true;
      }
    }
    return result;
  });
}

function emptyTotals() {
  return {
    cashInMinor: 0,
    cashOutMinor: 0,
    incomeMinor: 0,
    expensesMinor: 0,
    investmentInMinor: 0,
    investmentOutMinor: 0,
    financingMinor: 0,
    interestMinor: 0,
    refundsMinor: 0,
    bizumInMinor: 0,
    bizumOutMinor: 0,
    reimbursedMinor: 0,
    reimbursementsReceivedMinor: 0,
  };
}

function safe(amount: number) {
  if (!Number.isSafeInteger(amount))
    throw new RangeError('Monthly total exceeds safe integer precision');
  return amount;
}

export function monthlySummary(db: Database, month: string) {
  return summarize(monthlyEntries(db, month));
}

export function summarize(entries: ReturnType<typeof monthlyEntries>, emptyCurrency?: string) {
  const groups = Map.groupBy(entries, (row) => row.currency);
  if (!groups.size && emptyCurrency) groups.set(emptyCurrency, []);
  return Array.from(groups, ([currency, rows]) => {
    const totals = emptyTotals();
    const spending = new Map<string | null, number>();
    for (const { kind, amountMinor, allocated, bizum, category, income, spend } of rows) {
      if (kind === 'transfer' || !amountMinor) continue;
      const debit = amountMinor < 0;
      const amount = Math.abs(amountMinor);
      const remaining = amount - allocated;
      if (debit) {
        totals.cashOutMinor += amount;
        totals.reimbursedMinor += allocated;
        if (bizum) totals.bizumOutMinor += amount;
      } else {
        totals.cashInMinor += amount;
        totals.reimbursementsReceivedMinor += allocated;
        if (bizum) totals.bizumInMinor += amount;
      }
      if (!remaining) continue;
      if (kind === 'investment') {
        if (debit) totals.investmentOutMinor += remaining;
        else totals.investmentInMinor += remaining;
      } else if (kind === 'income' || kind === 'interest') {
        totals.incomeMinor += income;
        if (kind === 'interest') totals.interestMinor += remaining;
      } else {
        if (kind === 'financing') totals.financingMinor += remaining;
        if (kind === 'refund') totals.refundsMinor += remaining;
        totals.expensesMinor = safe(totals.expensesMinor + spend);
        spending.set(category, safe((spending.get(category) ?? 0) + spend));
      }
    }
    Object.values(totals).forEach(safe);
    return {
      currency,
      ...totals,
      savingsMinor: safe(totals.incomeMinor - totals.expensesMinor),
      cashFlowMinor: totals.cashInMinor - totals.cashOutMinor,
      spendingByCategory: Array.from(spending, ([category, amountMinor]) => ({
        category,
        amountMinor,
      })),
    };
  });
}
