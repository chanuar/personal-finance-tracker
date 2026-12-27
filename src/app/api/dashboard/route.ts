import {
  dashboard,
  evolution,
  editBizum,
  editOwnership,
  editSource,
  editCategories,
  editLink,
  editDescriptions,
  type DescriptionEdit,
} from '../../../server/dashboard';
import { openDatabase, hasFinancialSchema } from '../../../server/database/client';
import { storagePaths } from '../../../server/storage';
import { isLocal } from '../local';

const validMonth = (month: unknown) =>
  typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
const validRef = (ref: unknown) => typeof ref === 'string' && /^[a-f0-9]{64}$/.test(ref);
const validNote = (note: unknown) =>
  typeof note === 'string' && note.length <= 300 && !/\p{Cc}/u.test(note);

export async function PATCH(request: Request) {
  if (!isLocal(request)) return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (!body || !validMonth(body.month)) return new Response(null, { status: 400 });
  if (body.action === 'match') {
    if (!validRef(body.source) || !validRef(body.entry)) return new Response(null, { status: 400 });
  } else if (body.action === 'ownership') {
    if (!validRef(body.entry) || typeof body.own !== 'boolean')
      return new Response(null, { status: 400 });
  } else if (body.action === 'bizum') {
    if (!validRef(body.entry) || typeof body.confirmed !== 'boolean')
      return new Response(null, { status: 400 });
  } else if (body.action === 'classify') {
    if (
      !Array.isArray(body.entries) ||
      !body.entries.length ||
      !body.entries.every(validRef) ||
      new Set(body.entries).size !== body.entries.length ||
      (body.category !== null &&
        (typeof body.category !== 'string' ||
          !body.category.trim() ||
          body.category.length > 80 ||
          /\p{Cc}/u.test(body.category) ||
          /^sin categor[ií]a$/i.test(body.category.trim()))) ||
      (body.color !== undefined &&
        (!body.category ||
          typeof body.color !== 'string' ||
          !/^#[a-f0-9]{6}$/i.test(body.color))) ||
      (body.automatic !== undefined &&
        (typeof body.automatic !== 'boolean' || body.category !== null)) ||
      (body.remember !== undefined && typeof body.remember !== 'boolean') ||
      (body.history !== undefined && !validRef(body.history)) ||
      ((body.history !== undefined || body.remember) &&
        (body.entries.length !== 1 || !body.category))
    )
      return new Response(null, { status: 400 });
  } else if (body.action === 'describe') {
    if (
      !validRef(body.entry) ||
      !validNote(body.note) ||
      !Array.isArray(body.links) ||
      !body.links.every(
        (link: DescriptionEdit['links'][number]) =>
          link && validRef(link.ref) && validNote(link.note),
      )
    )
      return new Response(null, { status: 400 });
  } else if (
    !['reimburse', 'unlink', 'transfer', 'pair'].includes(body.action) ||
    (body.note !== undefined && !validNote(body.note)) ||
    !validMonth(body.purchaseMonth) ||
    !validRef(body.credit) ||
    !validRef(body.debit) ||
    !Number.isSafeInteger(body.amount) ||
    body.amount <= 0
  )
    return new Response(null, { status: 400 });
  try {
    const db = openDatabase(storagePaths().database);
    try {
      const saved =
        body.action === 'match'
          ? editSource(db, body)
          : body.action === 'ownership'
            ? editOwnership(db, body)
            : body.action === 'bizum'
              ? editBizum(db, body)
              : body.action === 'classify'
                ? editCategories(db, body)
                : body.action === 'describe'
                  ? editDescriptions(db, body)
                  : editLink(db, body);
      return new Response(null, { status: saved ? 204 : 409 });
    } finally {
      db.$client.close();
    }
  } catch {
    return new Response(null, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isLocal(request)) return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    (body.balances !== undefined && (body.balances !== true || body.evolution !== undefined)) ||
    (body.evolution !== undefined &&
      (body.evolution !== true || !body.currency || body.month !== undefined)) ||
    (body.month !== undefined && !validMonth(body.month)) ||
    (body.currency !== undefined &&
      (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)))
  )
    return new Response(null, { status: 400 });
  try {
    const db = openDatabase(storagePaths().database);
    try {
      db.$client.pragma('query_only = ON');
      const report = !hasFinancialSchema(db)
        ? null
        : body.evolution
          ? evolution(db, body.currency)
          : dashboard(db, body.month, body.currency, body.balances);
      return Response.json(report, { headers: { 'Cache-Control': 'private, no-store' } });
    } finally {
      db.$client.close();
    }
  } catch {
    return new Response(null, { status: 503 });
  }
}
