import { useEffect, useState } from 'react';
import type {
  LinkEdit,
  SourceEdit,
  OwnershipEdit,
  Report,
  DescriptionEdit,
  CategoryEdit,
  BizumEdit,
} from '../../server/dashboard';
import { CategoryForm } from './category-form';
import type { Row } from './daily';
import type { Detail } from './detail';
import { date, fold, matchesRow, rowTitle, type View } from './report';

export async function readReport(
  period: { month?: string; currency?: string; balances?: boolean },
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

  async function persist(
    edit: LinkEdit | DescriptionEdit | CategoryEdit | BizumEdit | SourceEdit | OwnershipEdit,
  ) {
    if (saving) return;
    save(true);
    setError('');
    notify('');
    try {
      const res = await fetch('/api/dashboard', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(edit),
      });
      if (res.status === 409) {
        setError('El movimiento ha cambiado. Actualiza el panel e inténtalo de nuevo.');
        return;
      }
      if (!res.ok) throw new Error();
      notify(
        {
          ownership:
            edit.action === 'ownership' && edit.own
              ? 'Traspaso propio guardado'
              : 'Marca de traspaso retirada',
          bizum:
            edit.action === 'bizum' && edit.confirmed
              ? 'Marcado como Bizum'
              : 'Marca de Bizum retirada',
          classify: 'Categoría guardada',
          describe: 'Descripción guardada',
          unlink: 'Vínculo eliminado',
          transfer: 'Traspaso confirmado',
          pair: 'Traspaso confirmado',
          match: 'Registro vinculado',
          reimburse: 'Reembolso vinculado',
        }[edit.action],
      );
      refresh();
    } catch {
      setError('No se pudo confirmar el cambio. Actualiza el panel antes de reintentar.');
    } finally {
      save(false);
    }
  }
  function editor(v: View, r: Row) {
    if (hidden) return null;
    const { month, currency, format } = v;
    function submit(
      action: LinkEdit['action'],
      target: { ref: string; date: string },
      value: number,
      source?: HTMLFormElement | string,
    ) {
      const note =
        typeof source === 'string'
          ? source
          : source
            ? String(new FormData(source).get('note') ?? '')
            : undefined;
      const incoming = r.amount > 0;
      const otherMonth = target.date.slice(0, 7);
      return persist({
        action,
        month: incoming ? month : otherMonth,
        credit: incoming ? r.ref : target.ref,
        purchaseMonth: incoming ? otherMonth : month,
        debit: incoming ? target.ref : r.ref,
        amount: value,
        note,
      });
    }
    const message = error && <p role="alert">{error}</p>;
    const description = (
      <div className="link-editor" key={r.ref}>
        {r.possibleBizum && (
          <p>
            El código bancario coincide con otros Bizum de esta cuenta. Comprueba el movimiento en
            tu banco antes de confirmarlo.
          </p>
        )}
        {r.kind === 'income' &&
          r.income > 0 &&
          !r.allocated &&
          !r.transfer &&
          (!r.bizum || r.bizumConfirmed) && (
            <button
              className="textlink"
              disabled={saving}
              onClick={() =>
                persist({ action: 'bizum', month, entry: r.ref, confirmed: !r.bizumConfirmed })
              }
            >
              {r.bizumConfirmed ? 'Quitar marca de Bizum' : 'Marcar como Bizum'}
            </button>
          )}
        {!r.links.length && (r.manualTransfer || (r.canMarkTransfer && !r.transfer)) && (
          <details>
            <summary>
              {r.manualTransfer ? 'Quitar marca de traspaso' : 'Marcar como traspaso propio'}
            </summary>
            <p>
              {r.manualTransfer
                ? 'Se volverá a clasificar el movimiento según sus datos y las reglas guardadas.'
                : 'Solo si el dinero se movió entre tus cuentas. Quedará fuera de ingresos y gastos aunque falte la otra parte.'}
            </p>
            <button
              type="button"
              className="confirm"
              disabled={saving}
              onClick={() =>
                persist({ action: 'ownership', month, entry: r.ref, own: !r.manualTransfer })
              }
            >
              {r.manualTransfer ? 'Retirar marca' : 'Confirmar cuenta propia'}
            </button>
          </details>
        )}
        {r.editable && (
          <details>
            <summary>Editar categoría</summary>
            <CategoryForm report={v} entries={[r.ref]} row={r} saving={saving} persist={persist} />
          </details>
        )}
        <details>
          <summary>
            {r.note || r.links.some((l) => l.note) ? 'Editar' : 'Añadir'}{' '}
            {r.links.length ? 'descripciones' : 'descripción'}
          </summary>
          <form
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const links = r.links.map((link, i) => ({
                ref: link.ref,
                note: String(form.get('link' + i) ?? ''),
              }));
              void persist({
                action: 'describe',
                month,
                entry: r.ref,
                note: String(form.get('note') ?? ''),
                links,
              });
            }}
          >
            <label>
              Descripción del movimiento
              <input
                name="note"
                maxLength={300}
                defaultValue={r.note ?? ''}
                placeholder="Ej. Comida de equipo"
              />
            </label>
            {r.links.map((link, i) => (
              <label key={link.ref}>
                Vínculo con {link.purchase?.name ?? link.person ?? link.bank} · {date(link.date)} ·{' '}
                {format(Math.abs(link.amount))}
                <input
                  name={'link' + i}
                  maxLength={300}
                  defaultValue={link.note ?? ''}
                  placeholder="Descripción del vínculo"
                />
              </label>
            ))}
            <button className="confirm" disabled={saving}>
              Guardar
            </button>
          </form>
        </details>
      </div>
    );
    const linkNote = (
      <label>
        Descripción del vínculo (opcional)
        <input name="note" autoComplete="off" maxLength={300} placeholder="Añade un detalle" />
      </label>
    );
    const linked = r.links[0];
    if (r.kind === 'transfer' && linked?.otherRef) {
      const target = { ref: linked.otherRef, date: linked.date };
      return (
        <div className="link-editor">
          {description}
          <details>
            <summary>Desvincular traspaso</summary>
            <p>
              Se quitará el vínculo. Las reglas automáticas seguirán aplicándose.
              {linked.note ? ' También se borrará la descripción del vínculo.' : ''}
            </p>
            <button
              className="confirm"
              disabled={saving}
              onClick={() => submit('unlink', target, Math.abs(r.amount), linked.note ?? '')}
            >
              Confirmar desvinculación
            </button>
          </details>
          {message}
        </div>
      );
    }
    const transfer = r.transfer;
    if (transfer)
      return (
        <div className="link-editor">
          <h3>¿Es un traspaso propio?</h3>
          <p>
            Hay un {r.amount > 0 ? 'cargo' : 'abono'} de {format(Math.abs(r.amount))} en{' '}
            {transfer.bank} del {date(transfer.date)}. Al confirmar, ambos movimientos quedarán
            fuera de ingresos y gastos.
          </p>
          {description}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit('transfer', transfer, Math.abs(r.amount), e.currentTarget);
            }}
          >
            {linkNote}
            <button className="confirm" disabled={saving}>
              Confirmar traspaso
            </button>
          </form>
          {message}
        </div>
      );

    if (!r.links.some((l) => l.purchase) && (r.kind !== 'income' || !r.bizum))
      return (
        <>
          {description}
          {message}
        </>
      );
    const options = period ? other?.rows : v.rows;
    const purchases = options?.filter(
      (p) => p.kind === 'expense' && p.spend > 0 && !r.links.some((l) => l.purchase?.ref === p.ref),
    );
    const purchase = purchases?.find((p) => p.ref === selected);
    const max = Math.min(r.income, purchase?.spend ?? 0);
    const value = v.parseAmount(amount);
    const term = fold(query.trim());
    const matches = purchases?.filter(
      (p) => matchesRow(p, term) || fold(date(p.date)).includes(term),
    );
    return (
      <div className="link-editor">
        {description}
        {r.links.map(
          ({ purchase: target, amount, note }) =>
            target && (
              <button
                className="textlink"
                key={target.ref}
                disabled={saving}
                onClick={() => submit('unlink', target, -amount, note ?? '')}
              >
                Desvincular {format(-amount)} de {target.name} · {date(target.date)}
                {note && ' y borrar la descripción del vínculo'}
              </button>
            ),
        )}
        {r.bizum && r.income > 0 && (
          <details>
            <summary>{r.allocated ? 'Vincular otra compra' : 'Marcar como reembolso'}</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (purchase && value > 0 && value <= max)
                  void submit('reimburse', purchase, value, e.currentTarget);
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
                  {(v.bookedMonths ?? v.months).map((m) => (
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
                        change(v.inputAmount(Math.min(r.income, p.spend)));
                      }}
                    >
                      <span>
                        {rowTitle(p)}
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
                  {linkNote}
                  {value > 0 && value <= max ? (
                    <p>
                      {rowTitle(purchase)} · Tu parte quedará en {format(purchase.spend - value)}.{' '}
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
  const batch = hidden
    ? undefined
    : (report: Report, entries: string[]) => (
        <>
          <CategoryForm report={report} entries={entries} saving={saving} persist={persist} />
          {error && <p role="alert">{error}</p>}
        </>
      );
  return { editor, notice, batch, review: { persist, saving, error } };
}
