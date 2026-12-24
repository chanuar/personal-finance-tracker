import { getSetupStatus } from '../server/setup';
import Banking from './banking';

export default function Setup({
  searchParams,
}: { searchParams?: Promise<Record<string, string | string[] | undefined>> } = {}) {
  let status;
  try {
    status = getSetupStatus();
  } catch {
    status = null;
  }

  return (
    <>
      <a className="skip" href="#main-content">
        Saltar al contenido
      </a>
      <main className="setup" id="main-content" tabIndex={-1}>
        {status?.ready && (
          <form method="get" action="/">
            <button className="refresh" type="submit">
              ← Volver a Pulso
            </button>
          </form>
        )}
        <header>
          <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
            <rect width="36" height="36" rx="10" fill="currentColor" />
            <path
              d="M9 17l8-8m-8 0h8v8m10 2-8 8m8 0h-8v-8"
              stroke="var(--mint)"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>
          Personal Finance Tracker
        </header>
        <h1>Configuración local</h1>
        <p>La comprobación de archivos y de SQLite se realiza en tu equipo.</p>
        {status ? (
          <dl>
            <div>
              <dt>Base de datos SQLite</dt>
              <dd data-ready={status.ready}>
                {status.ready
                  ? 'Disponible'
                  : 'Ejecuta npm run db:migrate para preparar la base de datos'}
              </dd>
            </div>
            <div>
              <dt>Configuración de Enable Banking</dt>
              <dd data-ready={status.configured}>
                {status.configured ? 'Detectada' : 'Revisa .env.local'}
              </dd>
            </div>
            <div>
              <dt>Archivo de clave privada</dt>
              <dd data-ready={status.keyCount === 1}>
                {status.keyCount === 1
                  ? 'Detectado'
                  : status.keyCount === 0
                    ? 'Falta el PEM'
                    : 'Hay varios PEM'}
              </dd>
            </div>
          </dl>
        ) : (
          <p role="alert">
            No se pudo abrir el almacenamiento local. Comprueba los permisos de la carpeta de datos
            y la instalación de SQLite.
          </p>
        )}
        <form method="get">
          <input type="hidden" name="settings" value="1" />
          <button type="submit" className="refresh">
            Volver a comprobar
          </button>
        </form>
        {process.env.LOCAL_BANK_HTTPS === '1' &&
          status?.ready &&
          status.configured &&
          status.keyCount === 1 && <Banking searchParams={searchParams} />}
      </main>
    </>
  );
}
