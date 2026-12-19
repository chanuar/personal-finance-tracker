import { and, eq, isNotNull, isNull, min, max, count } from 'drizzle-orm';
import { bankNames } from '../server/banking/client';
import { active, lastSync, latest } from '../server/banking/consent';
import { hasFinancialSchema, openDatabase } from '../server/database/client';
import { accounts, transactionSources } from '../server/database/schema';
import { storagePaths } from '../server/storage';
import AutoSync from './auto-sync';

export function readBanks() {
  const db = openDatabase(storagePaths().database);
  try {
    if (!hasFinancialSchema(db)) throw new Error('Pending migration');
    return bankNames.map((bank) => {
      const connection = latest(db, bank);
      const linked = active(connection);
      const valid = connection?.validUntil.toLocaleDateString('es-ES');
      const last = connection && lastSync(db, connection)?.toLocaleString('es-ES');
      const history =
        connection &&
        db
          .select({
            first: min(transactionSources.bookingDate),
            last: max(transactionSources.bookingDate),
          })
          .from(transactionSources)
          .innerJoin(accounts, eq(accounts.id, transactionSources.accountId))
          .where(
            and(eq(accounts.bankId, connection.bankId), isNotNull(transactionSources.connectionId)),
          )
          .get();
      const pending =
        connection &&
        db
          .select({ total: count() })
          .from(transactionSources)
          .innerJoin(accounts, eq(accounts.id, transactionSources.accountId))
          .where(
            and(eq(accounts.bankId, connection.bankId), isNull(transactionSources.transactionId)),
          )
          .get()?.total;
      return {
        bank,
        linked,
        last,
        valid,
        history,
        pending,
        revoked: !!connection?.revokedAt,
        canExtend: bank === 'Trade Republic' && linked && !!connection?.syncedAt,
      };
    });
  } finally {
    db.$client.close();
  }
}

export default async function Banking({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const result = (await searchParams)?.result;
  let banks;
  try {
    banks = readBanks();
  } catch {
    return (
      <p role="alert">
        Comprueba la base de datos y ejecuta npm run db:migrate para preparar la conexión bancaria.
      </p>
    );
  }
  return (
    <section className="banking" aria-labelledby="banks">
      <h2 id="banks">Conexiones bancarias</h2>
      <p>
        Enable Banking solo podrá leer saldos y movimientos. Con esta página abierta se actualizarán
        cada seis horas. Conecta un banco cada vez.
      </p>
      {result === 'failed' && (
        <p role="alert">
          No se completó la operación. Revisa el permiso del banco y, si usaste el móvil, la
          dirección de retorno. Si acabas de sincronizar, espera un minuto antes de consultar el
          histórico.
        </p>
      )}
      {result === 'connected' && (
        <p role="status">Cuenta conectada. La primera descarga puede tardar unos minutos.</p>
      )}
      {result === 'disconnected' && (
        <p role="status">Acceso revocado. Se conserva el historial local.</p>
      )}
      {result === 'history' && (
        <p role="status">Consulta de histórico completada. Comprueba el periodo disponible.</p>
      )}
      {banks.some((item) => item.linked) && <AutoSync />}
      <dl>
        {banks.map(({ bank, linked, last, valid, history, pending, revoked, canExtend }) => (
          <div key={bank}>
            <dt>
              {bank}
              <small>
                {linked
                  ? 'Permiso hasta el ' + valid
                  : revoked
                    ? 'Acceso cerrado'
                    : valid
                      ? 'Permiso caducado'
                      : 'Sin conectar'}
              </small>
              {last && <small>Última actualización el {last}</small>}
              {history?.first && (
                <small>
                  Movimientos del {history.first} al {history.last}
                </small>
              )}
              {!!pending && <small>{pending} registros pendientes de revisión</small>}
            </dt>
            <dd>
              <form
                action="/callback"
                method="post"
                target={linked ? undefined : '_blank'}
                rel="noopener"
              >
                <input type="hidden" name="bank" value={bank} />
                {canExtend && (
                  <button className="refresh" name="action" value="older">
                    Consultar 90 días anteriores
                  </button>
                )}
                <button
                  className="refresh"
                  name="action"
                  value={linked ? 'disconnect' : 'connect'}
                  aria-label={
                    (linked ? 'Revocar acceso a ' : valid ? 'Renovar ' : 'Conectar ') + bank
                  }
                >
                  {linked ? 'Revocar acceso' : valid ? 'Renovar' : 'Conectar'}
                </button>
              </form>
            </dd>
          </div>
        ))}
      </dl>
      <details>
        <summary>Terminar la autorización desde el móvil</summary>
        <p>
          Si el móvil no puede abrir localhost, copia la dirección completa y pégala aquí en el
          navegador donde iniciaste la conexión. Caduca en 10 minutos. No la envíes por chat.
        </p>
        <form action="/callback" method="post" autoComplete="off">
          <label htmlFor="callback">Dirección de retorno</label>
          <input id="callback" name="callback" type="password" autoComplete="off" required />
          <button className="refresh" name="action" value="mobile">
            Continuar
          </button>
        </form>
      </details>
    </section>
  );
}
