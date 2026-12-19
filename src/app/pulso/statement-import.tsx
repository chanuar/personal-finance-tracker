import { useEffect, useRef, useState } from 'react';
import type { StatementReview } from '../../server/statements/preview';
import { icon } from './icons';

const date = (value: string) =>
  new Date(value + 'T12:00:00').toLocaleDateString('es-ES', { dateStyle: 'medium' });

export function StatementImport({ onImport }: { onImport: () => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const reviewPanel = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<StatementReview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (document.activeElement === document.body) reviewPanel.current?.focus();
  }, [preview, error]);
  function reset() {
    trigger.current?.focus();
    if (picker.current) picker.current.value = '';
    setPreview(undefined);
    setError('');
  }
  async function review(token?: string) {
    const file = picker.current?.files?.[0];
    if (!file || busy) return;
    setBusy(true);
    setError('');
    try {
      if (file.size === 0 || file.size > 20 * 1024 * 1024) {
        setError('Selecciona un PDF de hasta 20 MB que no esté vacío.');
        return;
      }
      const res = await fetch('/api/statements', {
        method: token ? 'PATCH' : 'POST',
        headers: {
          'Content-Type': 'application/pdf',
          ...(token ? { 'X-Statement-Preview': token } : {}),
        },
        body: file,
      });
      if (res.status === 422) {
        setError((await res.json()).error);
        return;
      }
      if (!res.ok) throw new Error();
      const result: StatementReview = await res.json();
      setPreview(result);
      if (token) onImport();
    } catch {
      setError(
        token
          ? 'No se pudo confirmar la importación. Vuelve a revisar el PDF antes de intentarlo otra vez.'
          : 'No se pudo revisar el extracto. Comprueba la conexión local y el PDF.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <input
        type="file"
        accept=".pdf,application/pdf"
        hidden
        ref={picker}
        onChange={() => void review()}
      />
      <button
        ref={trigger}
        className="textlink import-pdf"
        disabled={busy}
        onClick={() => {
          reset();
          picker.current?.click();
        }}
      >
        {icon('upload', 16)}
        {busy ? (preview ? 'Guardando…' : 'Revisando…') : 'Importar PDF'}
      </button>
      {(preview || error) && (
        <section
          className="statement link-editor"
          aria-label="Extracto de Trade Republic"
          tabIndex={-1}
          ref={reviewPanel}
        >
          <div className="between">
            <h2>Trade Republic</h2>
            <button className="icon" aria-label="Cerrar extracto" disabled={busy} onClick={reset}>
              {icon('close')}
            </button>
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            preview && (
              <>
                <p>
                  Del {date(preview.start)} al {date(preview.end)} · {preview.total}{' '}
                  {preview.total === 1 ? 'movimiento' : 'movimientos'}
                </p>
                <div role="status">
                  {preview.duplicate
                    ? 'Este extracto ya está importado.'
                    : preview.token
                      ? 'Los saldos y totales cuadran. Aún no se ha guardado nada.'
                      : 'Importación completada. Copia de seguridad verificada.'}
                </div>
                {!preview.duplicate && (
                  <>
                    <dl>
                      <div>
                        <dt>Nuevos</dt>
                        <dd>{preview.created}</dd>
                      </div>
                      <div>
                        <dt>Coincidentes</dt>
                        <dd>{preview.matched}</dd>
                      </div>
                      <div>
                        <dt>Por revisar</dt>
                        <dd>{preview.pending ?? 0}</dd>
                      </div>
                    </dl>
                    {!!preview.pending && (
                      <p>
                        Hay coincidencias ambiguas. Se conservarán como pendientes y quedarán fuera
                        de los totales.
                      </p>
                    )}
                    {preview.token && (
                      <>
                        <p>Se creará una copia de seguridad local antes de guardar.</p>
                        <div className="inline">
                          <button
                            className="confirm"
                            disabled={busy}
                            onClick={() => void review(preview.token!)}
                          >
                            Confirmar importación
                          </button>
                          <button className="textlink" disabled={busy} onClick={reset}>
                            Cancelar
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
              </>
            )
          )}
        </section>
      )}
    </>
  );
}
