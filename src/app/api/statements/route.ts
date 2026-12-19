import { isLocal } from '../local';
import { readStatement } from '../../../server/statements/pdf';
import { reviewStatement } from '../../../server/statements/preview';
import { StatementError } from '../../../server/statements/trade-republic';

const headers = { 'Cache-Control': 'private, no-store' };

async function processStatement(request: Request, apply: boolean) {
  if (!isLocal(request, 'application/pdf')) return new Response(null, { status: 403 });
  const token = request.headers.get('x-statement-preview') ?? '';
  if (apply && !/^[a-f0-9]{64}$/.test(token)) return new Response(null, { status: 400 });
  const size = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(size) || size <= 0 || size > 20 * 1024 * 1024)
    return new Response(null, { status: 413 });
  try {
    const data = new Uint8Array(await request.arrayBuffer());
    if (data.length !== size || new TextDecoder().decode(data.subarray(0, 5)) !== '%PDF-')
      throw new StatementError('Selecciona un documento PDF válido.');
    const statement = await readStatement(data).catch((error) => {
      if (error instanceof StatementError) throw error;
      throw new StatementError(
        'No se pudo leer el PDF. Comprueba que se pueda abrir sin contraseña.',
      );
    });
    const result = reviewStatement(statement, apply ? token : undefined);
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof StatementError)
      return Response.json({ error: error.message }, { status: 422, headers });
    return new Response(null, { status: 503, headers });
  }
}

export const POST = (request: Request) => processStatement(request, false);
export const PATCH = (request: Request) => processStatement(request, true);
