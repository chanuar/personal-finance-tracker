import { dashboard, editLink } from '../../../server/dashboard';
import { openDatabase, hasFinancialSchema } from '../../../server/database/client';
import { storagePaths } from '../../../server/storage';

const validMonth = (month: unknown) =>
  typeof month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
const validRef = (ref: unknown) => typeof ref === 'string' && /^[a-f0-9]{64}$/.test(ref);

function isLocal(request: Request) {
  const host = request.headers.get('host');
  const protocol = process.env.LOCAL_BANK_HTTPS === '1' ? 'https' : 'http';
  return (
    host &&
    /^(localhost|127\.0\.0\.1):\d+$/.test(host) &&
    request.headers.get('origin') === protocol + '://' + host &&
    request.headers.get('content-type') === 'application/json'
  );
}

export async function PATCH(request: Request) {
  if (!isLocal(request)) return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (
    !body ||
    !['reimburse', 'unlink', 'top-up'].includes(body.action) ||
    !validMonth(body.month) ||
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
      return new Response(null, { status: editLink(db, body) ? 204 : 409 });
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
    (body.month !== undefined && !validMonth(body.month)) ||
    (body.currency !== undefined &&
      (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)))
  )
    return new Response(null, { status: 400 });
  try {
    const db = openDatabase(storagePaths().database);
    try {
      db.$client.pragma('query_only = ON');
      const report = hasFinancialSchema(db) ? dashboard(db, body.month, body.currency) : null;
      return Response.json(report, { headers: { 'Cache-Control': 'private, no-store' } });
    } finally {
      db.$client.close();
    }
  } catch {
    return new Response(null, { status: 503 });
  }
}
