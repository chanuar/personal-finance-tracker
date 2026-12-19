import { useEffect, useState } from 'react';
import type { LinkEdit, Report } from '../../server/dashboard';
import type { Row } from './daily';
import type { Detail } from './detail';
import { date, type View } from './report';

export async function readReport(
  period: { month?: string; currency?: string },
  signal: AbortSignal,
): Promise<Report | null> {
  const response = await fetch('/api/dashboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(period),
    signal,
  });
  if (!response.ok) throw new Error();
  return response.json();
}

function minor(value: string, unit: number) {
  const digits = Math.log10(unit);
  if (!/^\d+(?:[,.]\d+)?$/.test(value)) return 0;
  const [whole, fraction = ''] = value.split(/[,.]/);
  if (fraction.length > digits) return 0;
  const result = Number(whole + fraction.padEnd(digits, '0'));
  return Number.isSafeInteger(result) ? result : 0;
}

type Period = { month: string; currency: string };

export function useLinkEditor(refresh: () => void, hidden: boolean, active?: Detail) {
  const [period, choose] = useState<Period>();
  const [other, load] = useState<Report | null>();
  const [selected, select] = useState('');
  const [amount, change] = useState('');
  const [query, search] = useState('');
  const [saving, save] = useState(false);
  const [error, setError] = useState('');
  const [notice, notify] = useState('');
  const [previous, remember] = useState(active);

  if (previous !== active) {
    remember(active);
    choose(undefined);
    load(undefined);
    select('');
    change('');
    search('');
    setError('');
  }

  useEffect(() => {
    if (!period) return;
    const controller = new AbortController();
    readReport(period, controller.signal)
      .then((report) => {
        if (!controller.signal.aborted) load(report);
      })
      .catch(() => {
        if (!controller.signal.aborted) load(null);
      });
    return () => controller.abort();
  }, [period]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  function editor(v: View, r: Row) {
    if (r.kind !== 'income' || (!r.bizum && !r.topUp)) return null;
    if (hidden) return <p className="hint">Muestra los importes para revisar vínculos.</p>;
    const { month, currency, unit, format } = v;
    async function submit(
      action: LinkEdit['action'],
      target: { ref: string; date: string },
      value: number,
    ) {
      if (saving) return;
      save(true);
      setError('');
      notify('');
      const edit: LinkEdit = {
        action,
        month,
        credit: r.ref,
        purchaseMonth: target.date.slice(0, 7),
        debit: target.ref,
        amount: value,
      };
      try {
        const res = await fetch('/api/dashboard', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(edit),
        });
        if (res.status === 409) {
          setError('El vínculo ya no está disponible. Actualiza el panel y revisa los importes.');
          return;
        }
        if (!res.ok) throw new Error();
        notify(
          action === 'unlink'
            ? 'Vínculo eliminado'
            : action === 'top-up'
              ? 'Traspaso confirmado'
              : 'Reembolso vinculado',
        );
        refresh();
      } catch {
        setError('No se pudo confirmar el cambio. Actualiza el panel antes de reintentar.');
      } finally {
        save(false);
      }
    }
    const message = error && <p role="alert">{error}</p>;
    const topUp = r.topUp;
    if (topUp)
      return (
        <div className="link-editor">
          <h3>¿Es un traspaso propio?</h3>
          <p>
            Hay un cargo de {format(r.amount)} en {topUp.bank} del {date(topUp.date)}. Al confirmar,
            ambos movimientos quedarán fuera de ingresos y gastos.
          </p>
          <button
            className="confirm"
            disabled={saving}
            onClick={() => submit('top-up', topUp, r.amount)}
          >
            Confirmar traspaso
          </button>
          {message}
        </div>
      );

    const options = period ? other?.rows : v.rows;
    const purchases = options?.filter(
      (p) => p.kind === 'expense' && p.spend > 0 && !r.links.some((l) => l.purchase?.ref === p.ref),
    );
    const purchase = purchases?.find((p) => p.ref === selected);
    const max = Math.min(r.income, purchase?.spend ?? 0);
    const value = minor(amount, unit);
    const matches = purchases?.filter((p) =>
      (p.name + ' ' + p.bank + ' ' + p.category + ' ' + date(p.date))
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
    return (
      <div className="link-editor">
        {r.links.map(
          ({ purchase: target, amount }) =>
            target && (
              <button
                className="textlink"
                key={target.ref}
                disabled={saving}
                onClick={() => submit('unlink', target, -amount)}
              >
                Desvincular {format(-amount)} de {target.name} · {date(target.date)}
              </button>
            ),
        )}
        {r.income > 0 && (
          <details>
            <summary>{r.allocated ? 'Vincular otra compra' : 'Marcar como reembolso'}</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (purchase && value > 0 && value <= max)
                  void submit('reimburse', purchase, value);
              }}
            >
              <label>
                Mes de la compra
                <select
                  value={period?.month ?? month}
                  onChange={(e) => {
                    load(undefined);
                    choose(
                      e.target.value === month ? undefined : { month: e.target.value, currency },
                    );
                    select('');
                    search('');
                    change('');
                  }}
                >
                  {v.months.map((m) => (
                    <option key={m} value={m}>
                      {new Date(m + '-01T12:00:00').toLocaleDateString('es-ES', {
                        month: 'long',
                        year: 'numeric',
                      })}
                    </option>
                  ))}
                </select>
              </label>
              <input
                type="search"
                autoComplete="off"
                placeholder="Buscar por comercio, categoría o banco"
                aria-label="Buscar compra"
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  select('');
                }}
              />
              {!matches ? (
                <p>{other === null ? 'No se pudieron cargar las compras.' : 'Cargando compras…'}</p>
              ) : !matches.length ? (
                <p>No hay compras disponibles.</p>
              ) : (
                <div className="choices" role="group" aria-label="Compras disponibles">
                  {matches.map((p) => (
                    <button
                      type="button"
                      className="mini"
                      key={p.ref}
                      aria-pressed={selected === p.ref}
                      onClick={() => {
                        select(p.ref);
                        change(
                          (Math.min(r.income, p.spend) / unit)
                            .toFixed(Math.log10(unit))
                            .replace('.', ','),
                        );
                      }}
                    >
                      <span>
                        {p.name}
                        <small>
                          {date(p.date)} · {p.bank}
                        </small>
                      </span>
                      <span>
                        {format(-p.amount)}
                        {p.allocated > 0 && <small>Quedan {format(p.spend)}</small>}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {purchase && (
                <>
                  <label>
                    Importe a vincular ({currency})
                    <input
                      inputMode="decimal"
                      autoComplete="off"
                      value={amount}
                      onChange={(e) => change(e.target.value)}
                      required
                    />
                  </label>
                  {value > 0 && value <= max ? (
                    <p>
                      {purchase.name} · Tu parte quedará en {format(purchase.spend - value)}.{' '}
                      {r.income === value
                        ? 'El Bizum dejará de contar como ingreso.'
                        : 'El ingreso restante será de ' + format(r.income - value) + '.'}
                    </p>
                  ) : (
                    <p>Introduce un importe positivo de hasta {format(max)}.</p>
                  )}
                  <button className="confirm" disabled={saving || value <= 0 || value > max}>
                    Vincular reembolso
                  </button>
                </>
              )}
            </form>
          </details>
        )}
        {message}
      </div>
    );
  }
  return { editor, notice };
}
