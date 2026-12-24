import 'server-only';

import { eq, sql } from 'drizzle-orm';
import { digest, type Database } from './banking/consent';
import { classify, normalize, postingsWithDetails } from './classification';
import { accounts, banks, subscriptions, transactionLinks, transactions } from './database/schema';

type Saved = typeof subscriptions.$inferSelect;
export type Plan = Pick<Saved, 'name' | 'amountMinor' | 'months' | 'anchor'>;
export type Change =
  | { action: 'save'; ref?: string; plan: Plan }
  | { action: 'archive' | 'restore' | 'dismiss'; ref: string };

const intervals = [1, 3, 6, 12];
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const iso = (date: Date) => date.toISOString().slice(0, 10);

function addMonths(date: string, count: number) {
  const last = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) + count, 0));
  last.setUTCDate(Math.min(last.getUTCDate(), Number(date.slice(8))));
  return iso(last);
}

export function nextCharge({ anchor, months }: Pick<Plan, 'anchor' | 'months'>, today: string) {
  const offset = Math.max(0, Math.ceil((monthIndex(today) - monthIndex(anchor)) / months)) * months;
  const due = addMonths(anchor, offset);
  return due < today ? addMonths(anchor, offset + months) : due;
}

export function validPlan(plan: Plan) {
  return (
    !!plan &&
    typeof plan.name === 'string' &&
    !!plan.name.trim() &&
    plan.name.length <= 80 &&
    !/\p{Cc}/u.test(plan.name) &&
    Number.isSafeInteger(plan.amountMinor) &&
    plan.amountMinor > 0 &&
    plan.amountMinor <= 1_000_000_000 &&
    intervals.includes(plan.months) &&
    typeof plan.anchor === 'string' &&
    /^(19|20)\d\d-\d\d-\d\d$/.test(plan.anchor) &&
    Number.isFinite(Date.parse(plan.anchor)) &&
    iso(new Date(plan.anchor)) === plan.anchor
  );
}

type Reader = Pick<Database, 'select' | 'all'>;
type Posting = Pick<
  typeof transactions.$inferSelect,
  'amountMinor' | 'counterparty' | 'description' | 'kindOverride'
> & { bank: string; date: string; bankCode: string | null };

function candidates(db: Reader, currency: string, today: string, saved: Saved[]) {
  const rows = db.all<Posting>(sql`
    select p.details as description,p.party as counterparty,p.bank_details as bankDescription,p.kind_override as kindOverride,
      p.amount_minor as amountMinor, p.booking_date as date, b.name as bank,p.bank_code as bankCode
    from ${postingsWithDetails} p join ${accounts} a on a.id=p.account_id join ${banks} b on b.id=a.bank_id
    where p.status='booked' and p.amount_minor<0 and p.currency=${currency}
      and p.booking_date between date(${today},'-25 months') and ${today}
      and not exists (select 1 from ${transactionLinks} where debit_id=p.id)
    order by p.booking_date desc, p.id desc
  `);
  const charges = rows.flatMap((row) => {
    const merchant = classify(row)
      .merchant.replace(/\b(?=[A-Z\d]*\d)[A-Z\d]{6,}\b/g, '')
      .trim()
      .replace(/ +/g, ' ');
    if (
      !/\p{L}{3}/u.test(merchant) ||
      merchant.length > 80 ||
      /\d{4}|\bSIN CONCEPTO\b|^(PAGO|COMPRA|PAYPAL|STRIPE|RECIBO|TARJETA|ADEUDO)$/.test(merchant)
    )
      return [];
    return [{ bank: row.bank, date: row.date, price: -row.amountMinor, merchant }];
  });
  const grouped = Map.groupBy(charges, (r) =>
    digest(JSON.stringify([currency, r.bank, r.merchant])),
  );
  return [...grouped].flatMap(([source, group]) => {
    const [last, prior] = group;
    if (
      !last ||
      !prior ||
      saved.some((s) => s.source === source || (!s.source && normalize(s.name) === last.merchant))
    )
      return [];
    const day = 86400000;
    const months = intervals.find(
      (n) => Math.abs(Date.parse(last.date) - Date.parse(addMonths(prior.date, n))) <= 4 * day,
    );
    if (!months || Math.abs(prior.price - last.price) > prior.price * 0.1) return [];
    const expected = addMonths(prior.date, months);
    const keepPrior =
      monthIndex(last.date) !== monthIndex(expected) ||
      (expected === last.date && prior.date.slice(8) > last.date.slice(8));
    const anchor = keepPrior ? prior.date : last.date;
    const plan = { name: last.merchant, amountMinor: last.price, anchor, months };
    if (
      !validPlan(plan) ||
      Date.parse(addMonths(anchor, keepPrior ? 2 * months : months)) + 7 * day < Date.parse(today)
    )
      return [];
    return [
      {
        ...plan,
        source,
        bank: last.bank,
        previous: prior.date,
        last: last.date,
        ref: digest(JSON.stringify([source, prior, last])),
      },
    ];
  });
}

function savedRows(db: Reader, currency: string) {
  return db.select().from(subscriptions).where(eq(subscriptions.currency, currency)).all();
}
const reference = (row: Saved) => digest(JSON.stringify(row));
const localDate = () => new Date().toLocaleDateString('sv-SE');

export function readSubscriptions(db: Database, currency: string, today = localDate()) {
  return db.transaction((tx) => {
    const saved = savedRows(tx, currency);
    const items = saved
      .map((row) => {
        const { name, amountMinor, anchor, months, state } = row;
        return {
          name,
          amountMinor,
          anchor,
          months,
          state,
          ref: reference(row),
          next: nextCharge(row, today),
        };
      })
      .sort((a, b) => a.next.localeCompare(b.next));
    const annual = items.reduce(
      (sum, item) => sum + (item.state === 'active' ? item.amountMinor * (12 / item.months) : 0),
      0,
    );
    if (!Number.isSafeInteger(annual)) throw new RangeError('Invalid annual total');
    const suggestions = candidates(tx, currency, today, saved).map(
      ({ name, amountMinor, anchor, months, bank, previous, last, ref }) => ({
        name,
        amountMinor,
        anchor,
        months,
        bank,
        previous,
        last,
        ref,
      }),
    );
    return { today, items, annual, suggestions };
  });
}
export type SubscriptionReport = ReturnType<typeof readSubscriptions>;

export function changeSubscription(
  db: Database,
  currency: string,
  change: Change,
  today = localDate(),
) {
  return db.transaction(
    (tx) => {
      const saved = savedRows(tx, currency);
      const item = saved.find((r) => reference(r) === change.ref);
      const duplicate = (plan: Plan) =>
        saved.some(
          (r) =>
            r.id !== item?.id &&
            r.state === 'active' &&
            normalize(r.name) === normalize(plan.name) &&
            r.months === plan.months &&
            r.amountMinor === plan.amountMinor,
        );
      if (change.action === 'archive' || change.action === 'restore') {
        if (!item || (change.action === 'archive') !== (item.state === 'active')) return false;
        if (item.state === 'archived' && duplicate(item)) return false;
        if (item.state === 'dismissed')
          tx.delete(subscriptions).where(eq(subscriptions.id, item.id)).run();
        else
          tx.update(subscriptions)
            .set({ state: item.state === 'active' ? 'archived' : 'active' })
            .where(eq(subscriptions.id, item.id))
            .run();
        return true;
      }
      const candidate =
        change.ref && !item
          ? candidates(tx, currency, today, saved).find((s) => s.ref === change.ref)
          : undefined;
      if (change.ref && !item && !candidate) return false;
      const plan = change.action === 'save' ? change.plan : candidate;
      if (!plan || !validPlan(plan) || (item && item.state !== 'active')) return false;
      const { amountMinor, anchor, months } = plan;
      const name = plan.name.trim();
      if (change.action === 'save' && duplicate(plan)) return false;
      const fields = { name, amountMinor, anchor, months };
      if (item) tx.update(subscriptions).set(fields).where(eq(subscriptions.id, item.id)).run();
      else
        tx.insert(subscriptions)
          .values({
            ...fields,
            currency,
            source: candidate?.source,
            state: change.action === 'dismiss' ? 'dismissed' : 'active',
          })
          .run();
      return true;
    },
    { behavior: 'immediate' },
  );
}
