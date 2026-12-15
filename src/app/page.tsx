import { getSetupStatus } from '../server/setup';

export const dynamic = 'force-dynamic';

export default function Home() {
  let status;
  try {
    status = getSetupStatus();
  } catch {
    status = null;
  }

  return (
    <>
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
      <p>Esta comprobación se realiza en tu equipo. No se envían datos al banco.</p>
      {status ? (
        <dl>
          <div>
            <dt>Base de datos SQLite</dt>
            <dd>Disponible</dd>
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
          No se pudo abrir el almacenamiento local. Comprueba los permisos de la carpeta de datos y
          la instalación de SQLite.
        </p>
      )}
      <form method="get">
        <button type="submit" className="refresh">
          Volver a comprobar
        </button>
      </form>
    </>
  );
}
