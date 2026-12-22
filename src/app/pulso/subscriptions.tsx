import { useEffect, useRef, useState } from 'react';
import type { Change, Plan, SubscriptionReport } from '../../server/subscriptions';
import type { View } from './report';

const periods: Record<number, string> = {
  1: 'Mensual',
  3: 'Trimestral',
  6: 'Semestral',
  12: 'Anual',
};
const day = (date: string) =>
  new Date(date + 'T12:00:00').toLocaleDateString('es-ES', { dateStyle: 'medium' });
type Draft = Plan & { ref?: string };

async function request(currency: string, change?: Change): Promise<SubscriptionReport> {
  const response = await fetch('/api/subscriptions', {
    method: change ? 'PATCH' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currency, ...change }),
  });
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? 'Revisa si ya existe esa suscripción o si ha cambiado en otra ventana.'
        : 'No se pudieron cargar o guardar las suscripciones. Comprueba la base de datos local.',
    );
  return response.json();
}

export default function Subscriptions({
  view,
  hidden,
  version,
}: {
  view: View;
  hidden: boolean;
  version: number;
}) {
  const { currency, unit, money } = view;
  const [report, setReport] = useState<SubscriptionReport>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const start = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const editor = useRef<HTMLInputElement>(null);
  const generation = useRef(0);

  useEffect(() => {
    const current = ++generation.current;
    request(currency)
      .then((data) => {
        if (generation.current === current) setReport(data);
      })
      .catch((e) => {
        if (generation.current === current) setError(e.message);
      });
  }, [currency, version]);

  useEffect(() => {
    if (hidden) return;
    editor.current?.focus();
  }, [draft, hidden]);

  useEffect(() => {
    if (notice && document.activeElement === document.body) feedback.current?.focus();
  }, [notice]);

  async function save(change: Change) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const data = await request(currency, change);
      generation.current++;
      setReport(data);
      setDraft(undefined);
      setNotice(
        {
          save: 'Suscripción guardada.',
          archive: 'Archivada en Pulso. Si quieres cancelar el servicio, hazlo con el proveedor.',
          restore: 'Se ha restaurado el seguimiento.',
          dismiss: 'Sugerencia descartada.',
        }[change.action],
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  }

  if (!report)
    return error ? <p role="alert">{error}</p> : <p role="status">Cargando suscripciones…</p>;
  const active = report.items.filter((s) => s.state === 'active');
  const inactive = report.items.filter((s) => s.state !== 'active');
  const digits = Math.log10(unit);
  const open = (plan: Draft) => {
    setError('');
    setNotice('');
    setDraft(plan);
  };
  const cancel = () => {
    setDraft(undefined);
    setError('');
    start.current?.focus();
  };
  const actionsDisabled = busy || !!draft;
  return (
    <section className="subscriptions" aria-label="Seguimiento de suscripciones">
      <div className="headline">
        <div className="stat">
          <small>Media mensual</small>
          {money(Math.round(report.annual / 12))}
        </div>
        <div className="stat">
          <small>Coste anual</small>
          {money(report.annual)}
        </div>
        <div className="stat">
          <small>Activas</small>
          <strong className="money">{active.length}</strong>
        </div>
      </div>
      <p className="hint">
        Estimación con tus cuotas activas en {currency}. Solo los cobros reales cuentan como gasto.
      </p>
      <div className="section-title">
        <h2>Próximos cobros</h2>
        {!hidden && (
          <button
            className="textlink"
            ref={start}
            disabled={busy}
            onClick={() =>
              draft ? cancel() : open({ name: '', months: 1, amountMinor: 0, anchor: report.today })
            }
          >
            {draft ? 'Cerrar' : '+ Añadir'}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && (
        <p role="status" tabIndex={-1} ref={feedback}>
          {notice}
        </p>
      )}
      {draft && !hidden && (
        <div className="link-editor plan">
          <form
            key={draft.ref ?? 'new'}
            autoComplete="off"
            onSubmit={(event) => {
              event.preventDefault();
              const fields = new FormData(event.currentTarget);
              const price = String(fields.get('price')).trim().replace(',', '.');
              const [whole, fraction = ''] = price.split('.');
              const amountMinor = Number(whole + fraction.padEnd(digits, '0'));
              if (
                !/^\d+([.]\d+)?$/.test(price) ||
                fraction.length > digits ||
                !amountMinor ||
                amountMinor > 1_000_000_000
              ) {
                setError('Revisa el importe y los decimales de la cuota.');
                return;
              }
              void save({
                action: 'save',
                ref: draft.ref,
                plan: {
                  name: String(fields.get('name')),
                  amountMinor,
                  months: Number(fields.get('months')),
                  anchor: String(fields.get('anchor')),
                },
              });
            }}
          >
            <label>
              Servicio
              <input
                ref={editor}
                name="name"
                required
                maxLength={80}
                pattern=".*\S.*"
                defaultValue={draft.name}
              />
            </label>
            <label>
              Cuota ({currency})
              <input
                name="price"
                inputMode="decimal"
                placeholder={(0).toFixed(digits).replace('.', ',')}
                required
                defaultValue={
                  draft.amountMinor
                    ? (draft.amountMinor / unit).toFixed(digits).replace('.', ',')
                    : ''
                }
              />
            </label>
            <label>
              Frecuencia
              <select name="months" defaultValue={draft.months}>
                {Object.entries(periods).map(([m, title]) => (
                  <option key={m} value={m}>
                    {title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Fecha de un cobro
              <input
                name="anchor"
                type="date"
                min="1900-01-01"
                max="2099-12-31"
                required
                defaultValue={draft.anchor}
              />
            </label>
            <div className="inline">
              <button className="confirm" disabled={busy}>
                Guardar
              </button>
              <button className="textlink" type="button" disabled={busy} onClick={cancel}>
                Cancelar
              </button>
            </div>
          </form>
        </div>
      )}
      {!active.length && !draft && (
        <p className="hint">Aún no has confirmado ninguna suscripción.</p>
      )}
      {active.map((item) => (
        <div key={item.ref} className="plan-row">
          <div>
            <strong>{hidden ? 'Suscripción' : item.name}</strong>
            <small>{periods[item.months]}</small>
          </div>
          <time dateTime={item.next}>{item.next === report.today ? 'Hoy' : day(item.next)}</time>
          {money(item.amountMinor)}
          {!hidden && (
            <div className="inline">
              <button
                aria-label={'Editar ' + item.name}
                className="textlink"
                disabled={actionsDisabled}
                onClick={() => open(item)}
              >
                Editar
              </button>
              <button
                aria-label={'Archivar ' + item.name}
                className="textlink secondary"
                disabled={actionsDisabled}
                onClick={() => void save({ action: 'archive', ref: item.ref })}
              >
                Archivar
              </button>
            </div>
          )}
        </div>
      ))}
      {active.length > 0 && (
        <p className="hint">
          Las fechas son estimadas. Archivar solo cambia el seguimiento en Pulso.
        </p>
      )}
      {report.suggestions.length > 0 && (
        <>
          <div className="section-title">
            <h2>Por confirmar · {report.suggestions.length}</h2>
          </div>
          <p className="hint">
            Estas sugerencias se basan en dos cargos similares. Confirma solo los servicios que
            sigan activos.
          </p>
          {report.suggestions.map((item) => (
            <div key={item.ref} className="plan-row">
              <div>
                <strong>{hidden ? 'Posible suscripción' : item.name}</strong>
                <small>
                  {periods[item.months]} · {item.bank}
                </small>
              </div>
              <div className="muted">
                {day(item.previous)}
                <small>{day(item.anchor)}</small>
              </div>
              {money(item.amountMinor)}
              {!hidden && (
                <div className="inline">
                  <button
                    aria-label={'Revisar ' + item.name}
                    className="textlink"
                    disabled={actionsDisabled}
                    onClick={() => open(item)}
                  >
                    Revisar
                  </button>
                  <button
                    aria-label={'Descartar ' + item.name}
                    className="textlink secondary"
                    disabled={actionsDisabled}
                    onClick={() => void save({ action: 'dismiss', ref: item.ref })}
                  >
                    Descartar
                  </button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
      {inactive.length > 0 && !hidden && (
        <details className="link-editor">
          <summary>Archivadas y descartadas ({inactive.length})</summary>
          {inactive.map((item) => (
            <div key={item.ref} className="between plan-inactive">
              <span>
                {item.name} · {periods[item.months]}
              </span>
              <button
                className="textlink"
                disabled={actionsDisabled}
                onClick={() => void save({ action: 'restore', ref: item.ref })}
              >
                {item.state === 'archived' ? 'Reactivar' : 'Recuperar sugerencia'}
                <span className="sr-only"> {item.name}</span>
              </button>
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
