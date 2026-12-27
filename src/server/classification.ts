import 'server-only';

import { eq, inArray, sql } from 'drizzle-orm';
import type { openDatabase } from './database/client';
import {
  categories,
  merchantRules,
  transactions,
  transactionSources,
  transactionLinks,
} from './database/schema';

type Database = ReturnType<typeof openDatabase>;

type Posting = Pick<
  typeof transactions.$inferSelect,
  'amountMinor' | 'counterparty' | 'description' | 'kindOverride'
>;
type Kind = NonNullable<Posting['kindOverride']>;

export const postingsWithDetails = sql`(
  select t.*, coalesce((select description from ${transactionSources}
    where transaction_id = t.id and statement_id is not null
    order by id limit 1), t.description) as details,
    (select bank_code from ${transactionSources} where transaction_id=t.id and bank_code is not null
      order by bank_code='bizum' desc, id limit 1) as bank_code,
    (select group_concat(description, ' ') from ${transactionSources}
      where transaction_id=t.id and connection_id is not null) as bank_details,
    coalesce(t.counterparty, (select counterparty from ${transactionSources} where transaction_id=t.id
      and connection_id is not null and counterparty is not null order by id limit 1)) as party
  from ${transactions} t
)`;

export function normalize(value: string | null) {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export const exchangePattern = /^EXCHANGED TO ([A-Z]{3})$/;

const rules: [RegExp, string][] = [
  [
    /\b((SUPER|HIPER)MERCADOS?|SUPERMARKET|MERCADONA|LIDL|ALDI|CARREFOUR|SPAR|ALCAMPO|EROSKI)\b/,
    'Supermercado',
  ],
  [
    /\b(RESTAURANTS?|RESTAURANTES?|CAFETERIAS?|CAFE|COFFEE|PIZZERIA|PIZZA|BURGER|SUSHI|KEBAB|GRILL|MCDONALD ?S|KFC|UBER EATS|GLOVO|JUST EAT)\b/,
    'Restauración',
  ],
  [/\b(RENFE|METRO|TAXI|PARKING|CABIFY|UBER|GASOLINERA)\b/, 'Transporte'],
  [/\b(NETFLIX|SPOTIFY|YOUTUBE PREMIUM|DISNEY PLUS)\b/, 'Servicios digitales'],
  [/\b(FARMACIA|OPTICA|DENTISTA)\b/, 'Salud'],
  [/\b(AMAZON|ZARA|IKEA|DECATHLON)\b/, 'Compras'],
  [/\b(CINE|CINES|TEATRO)\b/, 'Ocio'],
  [/\b(HOTEL|AIRBNB|RYANAIR|VUELING)\b/, 'Viajes'],
];

export const standardCategories = [
  ...rules.map(([, name]) => name),
  'Nómina',
  'Dividendo',
  'Vivienda',
  'Personal',
];

function inferKind(debit: boolean, text: string, bizum: boolean): Kind {
  if (!bizum) {
    if (/^OPERAR\b/.test(text)) return 'investment';
    if (debit && /\b(CUOTA (DE )?(PRESTAMO|FINANCIACION|HIPOTECA)|CONSUMER FINANCE)\b/.test(text))
      return 'financing';
    if (!debit && /^(DEVOLUCION|REEMBOLSO|REFUND)\b/.test(text)) return 'refund';
    if (!debit && /^(INTERES|INTERESES|INTEREST)\b/.test(text)) return 'interest';
  }
  return debit ? 'expense' : 'income';
}

export function classify(
  row: Posting & {
    bizumConfirmed?: boolean;
    bankCode?: string | null;
    bankDescription?: string | null;
  },
) {
  const debit = row.amountMinor < 0;
  const party = normalize(row.counterparty);
  const description = normalize(row.description);
  const text = (description + ' ' + party).trim();
  const bizum =
    !!row.bizumConfirmed ||
    row.bankCode === 'bizum' ||
    /\bBIZUM\b/.test(text) ||
    /\bBIZUM\b/.test(normalize(row.bankDescription ?? null));
  const kind = row.kindOverride ?? inferKind(debit, text, bizum);
  const allowed = debit ? ['expense', 'financing'] : ['income', 'refund', 'interest'];
  if (kind !== 'investment' && kind !== 'transfer' && !allowed.includes(kind))
    throw new RangeError('Invalid transaction kind');

  let merchant = '';
  let suggestion: string | null = null;
  if (
    kind === 'expense' &&
    !bizum &&
    !/\b(TRANSFERENCIA|TRASPASO|TRANSFER|REVOLUT|RECARGA)\b/.test(text) &&
    !exchangePattern.test(description)
  ) {
    const label =
      party ||
      description.replace(
        /^(?:(?:PAGO|COMPRA|TRANSACCION) (?:CON )?)?(?:TARJETA|CARD PAYMENT)\b */,
        '',
      );
    if (
      /\p{L}{3}/u.test(label) &&
      !/^(COMPRA|PAGO|TARJETA|CARD PAYMENT|PAYPAL|REDSYS|STRIPE|RECIBO|ADEUDO|DOMICILIACION)$/.test(
        label,
      )
    ) {
      merchant = label;
      suggestion = rules.find(([pattern]) => pattern.test(label))?.[1] ?? null;
    }
  } else if (kind === 'income' && !bizum && /\bNOMINA\b/.test(description)) suggestion = 'Nómina';
  else if (kind === 'income' && !bizum && /\bDIVIDEND(OS?|S)?\b/.test(description))
    suggestion = 'Dividendo';
  return { kind, bizum, merchant, suggestion };
}

export function merchantHistory(tx: Pick<Database, 'all'>, preserveAfter?: number) {
  const rows = tx.all<Posting & { id: number }>(sql`
    select id, amount_minor as amountMinor, details as description, party as counterparty, bank_details as bankDescription, kind_override as kindOverride
    from ${postingsWithDetails} p
    where status='booked' and amount_minor<0 and not category_cleared
      and category_origin is not 'manual'
      and ${
        preserveAfter !== undefined
          ? sql`p.id > ${preserveAfter} and p.category_id is null`
          : sql`not exists (select 1 from ${transactionLinks} where debit_id=p.id
        group by debit_id having sum(amount_minor) >= -p.amount_minor)`
      }
      order by p.id
  `);
  const history = new Map<string, number[]>();
  for (const row of rows) {
    const { merchant } = classify(row);
    if (!merchant) continue;
    const ids = history.get(merchant) ?? [];
    ids.push(row.id);
    history.set(merchant, ids);
  }
  return history;
}

export function saveCategory(
  tx: Pick<Database, 'insert' | 'select'>,
  name: string,
  color?: string,
) {
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) throw new RangeError('Invalid category');
  tx.insert(categories).values({ name, color }).onConflictDoNothing().run();
  return tx.select().from(categories).where(eq(categories.name, name)).get()!.id;
}

export function rememberCategory(
  tx: Pick<Database, 'select' | 'insert' | 'update' | 'get' | 'all'>,
  merchant: string,
  categoryId: number,
) {
  const previous = tx
    .select()
    .from(merchantRules)
    .where(eq(merchantRules.merchant, merchant))
    .get();
  if (previous) {
    const affected = merchantHistory(tx, previous.afterId).get(merchant) ?? [];
    if (affected.length)
      tx.update(transactions)
        .set({ categoryId: previous.categoryId, categoryOrigin: 'rule' })
        .where(inArray(transactions.id, affected))
        .run();
  }
  const { afterId } = tx.get<{ afterId: number }>(
    sql`select max(id) as afterId from ${transactions}`,
  )!;
  tx.insert(merchantRules)
    .values({ merchant, categoryId, afterId })
    .onConflictDoUpdate({ target: merchantRules.merchant, set: { categoryId, afterId } })
    .run();
}
