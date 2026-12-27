import 'server-only';

import { eq, inArray, sql } from 'drizzle-orm';
import {
  merchantHistory,
  rememberCategory,
  saveCategory,
  standardCategories,
} from './classification';
import { bankNames } from './banking/client';
import { digest, lastSync, latest } from './banking/consent';
import type { openDatabase } from './database/client';
import {
  accounts,
  balances,
  banks,
  categories,
  transactions,
  transactionLinks,
  transactionLinkNotes,
} from './database/schema';
import { assignSource, pendingSources } from './source-review';
import { accountBalances } from './account-balances';
import { monthlyEntries, summarize } from './monthly-summary';
import { linkTransactions, reviewTransfers, unlinkTransactions } from './transaction-links';

type Database = ReturnType<typeof openDatabase>;
type Entry = ReturnType<typeof monthlyEntries>[number];

const reference = (entry: Entry) => digest(JSON.stringify(entry));
const editable = (e: Entry) =>
  e.kind !== 'transfer' && e.kind !== 'investment' && !!(e.income || e.spend);
const learnable = (e: Entry) => editable(e) && !!e.merchant;

function canPair(entry: Entry) {
  return entry.kind !== 'transfer' || entry.manualTransfer;
}

function categoryOptions(tx: Pick<Database, 'select'>) {
  const saved = tx
    .select({ name: categories.name, color: categories.color })
    .from(categories)
    .all();
  return [
    ...saved,
    ...standardCategories
      .filter((name) => !saved.some((c) => c.name === name))
      .map((name) => ({ name, color: null })),
  ].sort((a, b) => a.name.localeCompare(b.name, 'es'));
}

const historyRef = (ids: number[]) => digest(JSON.stringify(ids));

const labels = {
  transfer: 'Traspaso propio',
  financing: 'Financiación',
  investment: 'Inversión',
  income: 'Ingreso',
  interest: 'Intereses',
  refund: 'Devolución',
  expense: 'Cargo sin descripción',
};

function categoryName(entry: Entry) {
  if (entry.category) return entry.category;
  if (entry.bizum && entry.amountMinor > 0 && entry.allocated === entry.amountMinor)
    return 'Reembolso';
  if (entry.kind === 'expense' || entry.kind === 'financing' || entry.categoryOrigin === 'manual')
    return 'Sin categoría';
  return entry.bizum && entry.kind === 'income' ? 'Bizum' : labels[entry.kind];
}

export function evolution(db: Database, currency: string) {
  const entries = monthlyEntries(db, null)
    .filter((entry) => entry.currency === currency)
    .map((entry) => ({ ...entry, category: categoryName(entry) }));
  return Array.from(
    Map.groupBy(entries, (entry) => entry.date.slice(0, 7)),
    ([month, rows]) => {
      const { incomeMinor, expensesMinor, savingsMinor, cashFlowMinor, spendingByCategory } =
        summarize(rows)[0]!;
      return { month, incomeMinor, expensesMinor, savingsMinor, cashFlowMinor, spendingByCategory };
    },
  );
}

export type EvolutionMonth = ReturnType<typeof evolution>[number];

function title(entry: Entry) {
  if (entry.exchange) return 'Cambio de divisas';
  if (entry.topUp) return 'Recarga de Revolut';
  if (entry.kind === 'transfer' || entry.kind === 'financing') return labels[entry.kind];
  if (entry.bizum) return entry.amountMinor > 0 ? 'Bizum recibido' : 'Bizum enviado';
  if (entry.possibleBizum) return 'Posible Bizum';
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

function monthLinks(tx: Pick<Database, 'all'>, month: string, currency: string) {
  return tx
    .all<{
      source: number;
      target: number;
      bank: string;
      date: string;
      amount: number;
      note: string | null;
    }>(
      sql`
      select t.id as source, other.id as target, b.name as bank, other.booking_date as date,
        case when t.id=l.debit_id then l.amount_minor else -l.amount_minor end as amount,n.note
      from ${transactions} t join ${transactionLinks} l on t.id in (l.debit_id,l.credit_id)
      join ${transactions} other on other.id=case when t.id=l.debit_id then l.credit_id else l.debit_id end
      join ${accounts} a on a.id=other.account_id join ${banks} b on b.id=a.bank_id
      left join ${transactionLinkNotes} n on n.debit_id=l.debit_id and n.credit_id=l.credit_id
      where substr(t.booking_date,1,7)=${month} and t.currency=${currency}
    `,
    )
    .map((link) => ({ ...link, ref: digest(JSON.stringify(link)) }));
}

export function dashboard(
  db: Database,
  requestedMonth?: string,
  requestedCurrency?: string,
  includeBalances = false,
) {
  return db.transaction((tx) => {
    const periods = tx.all<{ month: string; currency: string }>(sql`
      select distinct substr(booking_date,1,7) as month, currency from ${transactions}
      where status='booked' order by month desc, currency
    `);
    const currencies = [...new Set(periods.map((p) => p.currency))];
    if (includeBalances) {
      const observed = tx.all<{ currency: string }>(
        sql`select distinct currency from ${balances} order by currency`,
      );
      for (const { currency } of observed) {
        if (currencies.includes(currency)) continue;
        if (accountBalances(tx, currency).some((bank) => Object.keys(bank.series).length))
          currencies.push(currency);
      }
    }
    const currency = requestedCurrency ?? (currencies.includes('EUR') ? 'EUR' : currencies[0]);
    if (!currency || !currencies.includes(currency)) return null;
    const holdings = includeBalances
      ? accountBalances(tx, currency).sort(
          (a, b) => bankNames.indexOf(a.bank) - bankNames.indexOf(b.bank),
        )
      : undefined;
    const bookedMonths = periods.filter((p) => p.currency === currency).map((p) => p.month);
    const months = holdings
      ? [...new Set([...bookedMonths, ...holdings.flatMap((h) => Object.keys(h.series))])]
          .sort()
          .reverse()
      : bookedMonths;
    const month = requestedMonth ?? months[0];
    if (!month || !months.includes(month)) return null;
    const review = reviewTransfers(tx);
    const candidates = review.suggestions;
    const entries = monthlyEntries(tx, month, review)
      .filter((e) => e.currency === currency)
      .reverse();
    const [totals] = summarize(entries, holdings ? currency : undefined);
    if (!totals) return null;
    const links = Map.groupBy(monthLinks(tx, month, currency), (link) => link.source);
    const positions = new Map(entries.map((e, i) => [e.id, i]));
    const history = new Map([[month, entries]]);
    function related(target: number, date: string) {
      const period = date.slice(0, 7);
      if (!history.has(period)) history.set(period, monthlyEntries(tx, period, review));
      return history.get(period)!.find((e) => e.id === target)!;
    }
    function purchase(target: number, date: string) {
      const other = related(target, date);
      return { ref: reference(other), name: title(other), bank: other.bank, date: other.date };
    }
    function candidate(e: Entry) {
      return { ref: reference(e), bank: e.bank, date: e.date, name: e.note || title(e) };
    }
    const pairs: {
      debit: ReturnType<typeof candidate>;
      credit: ReturnType<typeof candidate>;
      amount: number;
    }[] = [];
    const suggestions = new Map<
      number,
      { ref: string; bank: string; date: string; topUp: boolean }
    >();
    for (const { creditId, debitId, reason, ambiguous } of candidates) {
      if (ambiguous && !includeBalances) continue;
      for (const [source, target] of [
        [creditId, debitId],
        [debitId, creditId],
      ] as const) {
        const index = positions.get(source);
        if (index === undefined || !canPair(entries[index]!)) continue;
        const { date } = tx.get<{ date: string }>(
          sql`select booking_date as date from ${transactions} where id=${target}`,
        )!;
        const other = related(target, date);
        if (!canPair(other)) continue;
        if (ambiguous) {
          if (source === creditId && positions.has(debitId)) continue;
          const local = entries[index]!;
          const debit = source === debitId ? local : other;
          const credit = source === creditId ? local : other;
          pairs.push({
            debit: candidate(debit),
            credit: candidate(credit),
            amount: credit.amountMinor,
          });
          continue;
        }
        suggestions.set(source, {
          ref: reference(other),
          bank: other.bank,
          date,
          topUp: reason === 'top-up',
        });
      }
    }
    const matches = merchantHistory(tx);
    const fingerprints = new Map<string, string>();
    const rows = entries.map((entry, index) => {
      const { amountMinor, bank, date, kind, bizum, allocated, flow, income, spend, category } =
        entry;
      const transfer = suggestions.get(entry.id);
      const ids = matches.get(entry.merchant) ?? [];
      const count = learnable(entry) ? ids.length - (ids.includes(entry.id) ? 1 : 0) : null;
      if (count && !fingerprints.has(entry.merchant))
        fingerprints.set(entry.merchant, historyRef(ids));
      return {
        index,
        ref: reference(entry),
        person: entry.person,
        note: entry.note,
        transfer,
        name:
          amountMinor > 0 && transfer?.topUp
            ? 'Recarga de Revolut'
            : bizum && amountMinor > 0 && allocated > 0
              ? 'Bizum · Reembolso'
              : title(entry),
        amount: amountMinor,
        bank,
        date,
        kind,
        bizum,
        bizumConfirmed: entry.bizumConfirmed,
        possibleBizum: entry.possibleBizum && !transfer,
        allocated,
        flow,
        income,
        spend,
        editable: editable(entry),
        ownTransfer: entry.ownTransfer,
        manualTransfer: entry.manualTransfer,
        canMarkTransfer: entry.canMarkTransfer,
        pending: spend > 0 && !category,
        categoryOrigin: entry.categoryOrigin,
        recurring: entry.recurring,
        sameMerchant: count,
        historyRef: count ? fingerprints.get(entry.merchant) : undefined,
        variable: /^(casa|vivienda|alquiler|hipoteca)$/i.test(category ?? '') ? 0 : spend,
        category: categoryName(entry),
        links: (links.get(entry.id) ?? []).map(({ target, bank, date, amount, ref, note }) => ({
          ref,
          otherRef: kind === 'transfer' ? reference(related(target, date)) : undefined,
          note,
          person: amount > 0 && kind !== 'transfer' ? related(target, date).person : null,
          purchase: kind !== 'transfer' && amount < 0 ? purchase(target, date) : undefined,
          index: positions.get(target) ?? null,
          bank,
          date,
          amount,
        })),
      };
    });
    const pending = includeBalances
      ? pendingSources(tx, month, currency).map(({ ref, statement, ordinal, targets }) => ({
          ref,
          statement,
          ordinal,
          indices: targets.map((target) => positions.get(target)!),
        }))
      : undefined;
    const connections = bankNames.flatMap((bank) => {
      const connection = latest(tx, bank);
      if (!connection) return [];
      return [
        {
          bank,
          syncedAt: lastSync(tx, connection)?.getTime() ?? null,
          validUntil: connection.validUntil.getTime(),
          closed: !!connection.revokedAt || !connection.sessionId,
        },
      ];
    });
    return {
      months,
      month,
      currencies,
      currency,
      rows,
      totals,
      options: categoryOptions(tx),
      connections,
      holdings,
      pending,
      pairs: includeBalances ? pairs : undefined,
      bookedMonths: holdings ? bookedMonths : undefined,
    };
  });
}

export type Report = NonNullable<ReturnType<typeof dashboard>>;

export type SourceEdit = { action: 'match'; month: string; source: string; entry: string };
export function editSource(db: Database, edit: SourceEdit) {
  return db.transaction(
    (tx) => {
      const entry = monthlyEntries(tx, edit.month).find((e) => reference(e) === edit.entry);
      return !!entry && assignSource(tx, edit.month, entry.currency, edit.source, entry.id);
    },
    { behavior: 'immediate' },
  );
}

export type OwnershipEdit = {
  action: 'ownership';
  month: string;
  entry: string;
  own: boolean;
};

export function editOwnership(db: Database, edit: OwnershipEdit) {
  return db.transaction(
    (tx) => {
      const row = monthlyEntries(tx, edit.month).find((e) => reference(e) === edit.entry);
      if (!row || (edit.own ? !row.canMarkTransfer : !row.manualTransfer)) return false;
      if (monthLinks(tx, edit.month, row.currency).some((link) => link.source === row.id))
        return false;
      tx.update(transactions)
        .set({ kindOverride: edit.own ? 'transfer' : null })
        .where(eq(transactions.id, row.id))
        .run();
      return true;
    },
    { behavior: 'immediate' },
  );
}

export type BizumEdit = {
  action: 'bizum';
  month: string;
  entry: string;
  confirmed: boolean;
};

export function editBizum(db: Database, edit: BizumEdit) {
  return db.transaction((tx) => {
    const row = monthlyEntries(tx, edit.month).find((e) => reference(e) === edit.entry);
    if (
      !row ||
      row.kind !== 'income' ||
      row.income <= 0 ||
      row.allocated ||
      row.bizum !== row.bizumConfirmed ||
      row.bizumConfirmed === edit.confirmed
    )
      return false;
    tx.update(transactions)
      .set({ bizumConfirmed: edit.confirmed })
      .where(eq(transactions.id, row.id))
      .run();
    return true;
  });
}

export type CategoryEdit = {
  action: 'classify';
  month: string;
  entries: string[];
  category: string | null;
  color?: string;
  automatic?: boolean;
  remember?: boolean;
  history?: string;
};

export function editCategories(db: Database, edit: CategoryEdit) {
  return db.transaction(
    (tx) => {
      const refs = new Set(edit.entries);
      const rows = monthlyEntries(tx, edit.month).filter((e) => refs.has(reference(e)));
      const entry = rows[0];
      if (
        !entry ||
        rows.length !== edit.entries.length ||
        rows.some((e) => !editable(e) || e.currency !== entry.currency)
      )
        return false;
      const name = edit.category?.trim();
      const existing =
        name &&
        categoryOptions(tx).find(
          (c) => c.name.localeCompare(name, 'es', { sensitivity: 'base' }) === 0,
        );
      if (name && (edit.color ? existing : !existing || existing.name !== name)) return false;
      const merchantEdit = edit.remember || edit.history !== undefined;
      if (merchantEdit && (!name || rows.length !== 1 || !learnable(entry))) return false;
      const ids = edit.history !== undefined ? (merchantHistory(tx).get(entry.merchant) ?? []) : [];
      const history = ids.filter((id) => id !== entry.id);
      if (edit.history !== undefined && (!history.length || historyRef(ids) !== edit.history))
        return false;
      const categoryId = name ? saveCategory(tx, name, edit.color) : null;
      if (categoryId && edit.remember) rememberCategory(tx, entry.merchant, categoryId);
      if (categoryId && edit.history)
        tx.update(transactions)
          .set({ categoryId, categoryOrigin: 'rule' })
          .where(inArray(transactions.id, history))
          .run();
      tx.update(transactions)
        .set({
          categoryId,
          categoryOrigin: categoryId ? 'manual' : null,
          categoryCleared: !categoryId && !edit.automatic,
        })
        .where(
          inArray(
            transactions.id,
            rows.map((e) => e.id),
          ),
        )
        .run();
      return true;
    },
    { behavior: 'immediate' },
  );
}

export type DescriptionEdit = {
  action: 'describe';
  month: string;
  entry: string;
  note: string;
  links: { ref: string; note: string }[];
};

function saveLinkNote(tx: Pick<Database, 'run'>, debitId: number, creditId: number, note: string) {
  if (note)
    tx.run(sql`insert into ${transactionLinkNotes} (debit_id,credit_id,note)
    values (${debitId},${creditId},${note}) on conflict(debit_id,credit_id) do update set note=excluded.note`);
  else
    tx.run(
      sql`delete from ${transactionLinkNotes} where debit_id=${debitId} and credit_id=${creditId}`,
    );
}

export function editDescriptions(db: Database, edit: DescriptionEdit) {
  return db.transaction((tx) => {
    const entry = monthlyEntries(tx, edit.month).find((row) => reference(row) === edit.entry);
    if (!entry) return false;
    const links = monthLinks(tx, edit.month, entry.currency).filter((l) => l.source === entry.id);
    const notes = new Map(edit.links.map((l) => [l.ref, l.note.trim()]));
    if (links.length !== edit.links.length || links.some((l) => !notes.has(l.ref))) return false;
    tx.update(transactions)
      .set({ note: edit.note.trim() || null })
      .where(eq(transactions.id, entry.id))
      .run();
    for (const link of links) {
      const note = notes.get(link.ref)!;
      if (note === (link.note ?? '')) continue;
      const [debit, credit] =
        entry.amountMinor < 0 ? [entry.id, link.target] : [link.target, entry.id];
      saveLinkNote(tx, debit, credit, note);
    }
    return true;
  });
}

export type LinkEdit = {
  note?: string;
  action: 'reimburse' | 'unlink' | 'transfer' | 'pair';
  month: string;
  credit: string;
  purchaseMonth: string;
  debit: string;
  amount: number;
};

export function editLink(db: Database, edit: LinkEdit) {
  return db.transaction((tx) => {
    const review =
      edit.action === 'transfer' || edit.action === 'pair' ? reviewTransfers(tx) : undefined;
    const credits = monthlyEntries(tx, edit.month, review);
    const debits =
      edit.month === edit.purchaseMonth ? credits : monthlyEntries(tx, edit.purchaseMonth, review);
    const credit = credits.find((e) => reference(e) === edit.credit);
    const debit = debits.find((e) => reference(e) === edit.debit);
    const amountMinor = edit.amount;
    if (
      !credit ||
      !debit ||
      credit.currency !== debit.currency ||
      credit.amountMinor <= 0 ||
      debit.amountMinor >= 0 ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0
    )
      return false;
    const debitId = debit.id,
      creditId = credit.id;
    if (review) {
      if (
        amountMinor !== credit.amountMinor ||
        !canPair(credit) ||
        !canPair(debit) ||
        !review.suggestions.some(
          (p) =>
            p.ambiguous === (edit.action === 'pair') &&
            p.debitId === debitId &&
            p.creditId === creditId,
        )
      )
        return false;
      linkTransactions(tx, [{ debitId, creditId, amountMinor, kind: 'transfer' }]);
      if (edit.note?.trim()) saveLinkNote(tx, debitId, creditId, edit.note.trim());
      return true;
    }
    const transfer = credit.kind === 'transfer' && debit.kind === 'transfer';
    const existing = tx.get<{
      amount: number;
      note: string | null;
    }>(sql`select amount_minor as amount,n.note from ${transactionLinks}
      left join ${transactionLinkNotes} n using(debit_id,credit_id)
      where debit_id=${debitId} and credit_id=${creditId} and kind=${transfer ? 'transfer' : 'reimbursement'}`);
    if (edit.action === 'unlink')
      return (
        existing?.amount === amountMinor &&
        (existing.note ?? '') === (edit.note ?? '') &&
        unlinkTransactions(tx, debitId, creditId) === 1
      );
    if (
      edit.action !== 'reimburse' ||
      credit.kind !== 'income' ||
      !credit.bizum ||
      transfer ||
      existing ||
      debit.kind !== 'expense' ||
      amountMinor > debit.spend ||
      amountMinor > credit.income
    )
      return false;
    linkTransactions(tx, [{ debitId, creditId, amountMinor, kind: 'reimbursement' }]);
    if (edit.note?.trim()) saveLinkNote(tx, debitId, creditId, edit.note.trim());
    return true;
  });
}
