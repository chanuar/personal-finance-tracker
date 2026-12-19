import 'server-only';

import { eq, sql } from 'drizzle-orm';
import type { openDatabase } from './database/client';
import { categories, merchantRules, transactions, transactionSources } from './database/schema';

type Posting = Pick<
  typeof transactions.$inferSelect,
  'amountMinor' | 'counterparty' | 'description' | 'kindOverride'
>;
type Kind = NonNullable<Posting['kindOverride']>;

export const postingsWithDetails = sql`(
  select t.*, coalesce((select description from ${transactionSources}
    where transaction_id = t.id and statement_id is not null
    order by id limit 1), t.description) as details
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

export function classify(row: Posting) {
  const debit = row.amountMinor < 0;
  const party = normalize(row.counterparty);
  const description = normalize(row.description);
  const text = (description + ' ' + party).trim();
  const bizum = /\bBIZUM\b/.test(text);
  const kind = row.kindOverride ?? inferKind(debit, text, bizum);
  const allowed = debit ? ['expense', 'financing'] : ['income', 'refund', 'interest'];
  if (kind !== 'investment' && !allowed.includes(kind))
    throw new RangeError('Invalid transaction kind');

  let merchant = '';
  let suggestion: string | null = null;
  if (
    kind === 'expense' &&
    !bizum &&
    !/\b(TRANSFERENCIA|TRASPASO|TRANSFER|REVOLUT|RECARGA)\b/.test(text)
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

export function setClassification(
  db: ReturnType<typeof openDatabase>,
  id: number,
  edit: { category?: string | null; kind?: Kind | null; remember?: boolean },
) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new RangeError('Invalid transaction');
  if (edit.remember !== undefined && typeof edit.remember !== 'boolean')
    throw new RangeError('Invalid merchant preference');
  db.transaction((tx) => {
    const row = tx.get<
      Posting & Pick<typeof transactions.$inferSelect, 'categoryId' | 'categoryOrigin'>
    >(sql`
      select amount_minor as amountMinor, details as description, counterparty,
        kind_override as kindOverride, category_id as categoryId, category_origin as categoryOrigin
      from ${postingsWithDetails} where id = ${id} and status = 'booked'
    `);
    if (!row || !row.amountMinor) throw new RangeError('Invalid transaction');
    const kindOverride = edit.kind === undefined ? row.kindOverride : edit.kind;
    const { merchant } = classify({ ...row, kindOverride });
    let { categoryId, categoryOrigin } = row;
    if (edit.category !== undefined) {
      categoryId = null;
      categoryOrigin = null;
      if (edit.category !== null) {
        const name = edit.category.trim();
        if (!name || name.length > 80 || /\p{Cc}/u.test(name))
          throw new RangeError('Invalid category');
        tx.insert(categories).values({ name }).onConflictDoNothing().run();
        categoryId = tx.select().from(categories).where(eq(categories.name, name)).get()!.id;
        categoryOrigin = 'manual';
      }
    }
    if (edit.remember) {
      if (!merchant || edit.category === undefined) throw new RangeError('No specific merchant');
      if (categoryId === null)
        tx.delete(merchantRules).where(eq(merchantRules.merchant, merchant)).run();
      else
        tx.insert(merchantRules)
          .values({ merchant, categoryId })
          .onConflictDoUpdate({ target: merchantRules.merchant, set: { categoryId } })
          .run();
    }
    tx.update(transactions)
      .set({ categoryId, categoryOrigin, kindOverride })
      .where(eq(transactions.id, id))
      .run();
  });
}
