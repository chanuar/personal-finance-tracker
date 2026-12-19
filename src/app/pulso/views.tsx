import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { icon } from './icons';
import { StatementImport } from './statement-import';
import {
  bankColor,
  categoryStyle,
  date,
  gross,
  sum,
  fold,
  matchesRow,
  rowTitle,
  type View,
} from './report';

export type Filters = {
  bank?: string;
  category?: string;
  kind?: string;
  query?: string;
  selected?: string[];
};
type Browse = (filters?: Filters) => void;

export function breakdown({ groups, rows, totals, money, list, colors }: View, browse: Browse) {
  const max = Math.max(...groups.map((g) => Math.abs(g.amount)));
  return (
    <div className="lower">
      <section>
        <div className="heading">
          <h2>Por categoría</h2>
          <button
            aria-label="Desglose de gastos"
            className="icon"
            onClick={() => browse({ kind: 'spend' })}
          >
            {icon('up')}
          </button>
        </div>
        {groups.length === 0 && <p className="hint">Sin gastos este mes.</p>}
        {groups.map(({ name, amount }, i) => (
          <button
            key={name}
            onClick={() => browse({ category: name, kind: 'spend' })}
            className="cat"
            style={categoryStyle(i, amount / max, colors.get(name))}
          >
            <span>{name}</span>
            <span className="track" />
            {money(amount)}
            <small className="pct money">
              {totals.expensesMinor > 0
                ? Math.round((100 * amount) / totals.expensesMinor) + ' %'
                : ''}
            </small>
          </button>
        ))}
      </section>
      <section>
        <div className="heading">
          <h2>Últimos movimientos</h2>
          <button onClick={() => browse()} className="textlink">
            Ver todos {icon('arrow', 17)}
          </button>
        </div>
        {list(rows.slice(0, 6))}
      </section>
    </div>
  );
}

const types = {
  spend: 'Gastos',
  income: 'Ingresos',
  in: 'Entradas',
  out: 'Salidas',
};
export function movements(
  v: View,
  filters: Filters,
  update: (filters: Filters) => void,
  batch?: (report: View, entries: string[]) => ReactNode,
  onImport?: () => void,
) {
  const { rows, banks, categories, money, table } = v;
  const { bank, category, kind, query = '', selected } = filters;
  const set = (next: Filters) => update({ ...next, selected: undefined });
  const term = fold(query.trim());
  const matches = rows.filter((r) => (!bank || r.bank === bank) && matchesRow(r, term));
  const pending = matches.filter((r) => r.pending).length;
  const spending = kind === 'spend' || kind === 'pending';
  const visible = matches.filter(
    (r) =>
      (!category || r.category === category) &&
      (!kind ||
        (kind === 'pending'
          ? r.pending
          : kind === 'spend'
            ? r.spend !== 0
            : kind === 'income'
              ? r.income !== 0
              : kind === 'in'
                ? r.amount > 0
                : r.amount < 0)),
  );
  const eligible = visible.filter((r) => r.editable).map((r) => r.ref);
  const select = (refs?: string[]) => update({ ...filters, selected: refs });
  const selection = selected && {
    refs: selected,
    toggle: (ref: string) =>
      select(selected.includes(ref) ? selected.filter((s) => s !== ref) : [...selected, ref]),
  };
  const total = sum(visible, (r) => (spending ? r.spend : kind === 'income' ? r.income : r.amount));
  return (
    <>
      <div className="filterbar">
        <label className="search">
          {icon('search')}
          <input
            type="search"
            autoComplete="off"
            aria-label="Buscar movimientos"
            placeholder="Buscar por persona, descripción o banco"
            value={query}
            onChange={(e) => set({ ...filters, query: e.target.value })}
          />
        </label>
        <select
          aria-label="Cuenta"
          value={bank ?? ''}
          onChange={(e) => set({ ...filters, bank: e.target.value })}
        >
          <option value="">Todas las cuentas</option>
          {banks.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <select
          aria-label="Categoría"
          value={category ?? ''}
          onChange={(e) =>
            set({
              ...filters,
              category: e.target.value,
              kind: kind === 'pending' ? undefined : kind,
            })
          }
        >
          <option value="">Categorías</option>
          {categories.map((c) => (
            <option key={c.name}>{c.name}</option>
          ))}
        </select>
        <select
          aria-label="Tipo"
          value={spending ? 'spend' : (kind ?? '')}
          onChange={(e) => set({ ...filters, kind: e.target.value })}
        >
          <option value="">Todos los tipos</option>
          {Object.entries(types).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button className="textlink" onClick={() => set({})}>
          Limpiar
        </button>
      </div>
      <div className="between movement-actions">
        <button
          className="pending"
          aria-pressed={kind === 'pending'}
          onClick={() => set({ bank, query, kind: kind === 'pending' ? undefined : 'pending' })}
        >
          Sin categorizar <b>{pending}</b>
        </button>
        {batch && !selected && onImport && <StatementImport onImport={onImport} />}
        {batch && (
          <button
            className="textlink"
            disabled={!eligible.length && !selected}
            onClick={() => select(selected ? undefined : [])}
          >
            {selected ? 'Cancelar' : 'Seleccionar'}
          </button>
        )}
      </div>
      <div className="meta" aria-live="polite">
        <span>
          {visible.length} {visible.length === 1 ? 'movimiento' : 'movimientos'}
        </span>
        <span>
          {spending ? 'Gasto real' : kind === 'income' ? 'Ingresos' : 'Suma de importes'}{' '}
          {money(total)}
        </span>
      </div>
      {(spending || kind === 'income') && (
        <p className="hint">
          El total descuenta los reembolsos vinculados. Cada fila conserva el importe original.
        </p>
      )}
      {selected && batch && (
        <div className="link-editor bulk">
          <div className="between">
            <span aria-live="polite">
              {selected.length} de {eligible.length} seleccionados
            </span>
            <button
              className="textlink"
              onClick={() => select(selected.length === eligible.length ? [] : eligible)}
            >
              {selected.length === eligible.length ? 'Desmarcar todos' : 'Marcar todos'}
            </button>
          </div>
          {selected.length > 0 && batch(v, selected)}
        </div>
      )}
      {table(visible, selection)}
    </>
  );
}

function headline(v: View, plus: number, minus: number, bizum = false) {
  const stat = (label: string, value: number) => (
    <div className="stat">
      <small>{label}</small>
      {v.money(value)}
    </div>
  );
  return (
    <div className="headline">
      {stat('Flujo neto', plus - minus)}
      {stat(bizum ? 'Recibidos' : 'Entradas', plus)}
      {stat(bizum ? 'Enviados' : 'Salidas', minus)}
    </div>
  );
}

function Connections({ items }: { items: View['connections'] }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      <div className="section-title">
        <h2>Sincronización</h2>
        <Link className="textlink" href="/?settings=1#banks" prefetch={false}>
          Gestionar permisos
        </Link>
      </div>
      {items.map(({ bank, syncedAt, validUntil, closed }) => (
        <div className="connection" key={bank}>
          <strong>{bank}</strong>
          <span>
            {syncedAt === null
              ? 'Sin descargas'
              : 'Última descarga · ' +
                new Date(syncedAt).toLocaleString('es-ES', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
          </span>
          <span className={closed || validUntil <= now ? 'inactive' : undefined}>
            {closed
              ? 'Acceso cerrado'
              : validUntil <= now
                ? 'Permiso caducado'
                : 'Permiso hasta el ' + new Date(validUntil).toLocaleDateString('es-ES')}
          </span>
        </div>
      ))}
    </>
  );
}

export function accounts(v: View, browse: Browse) {
  const { totals, banks, rows, format, list } = v;
  const pending = rows.filter(
    (r) => r.transfer && (r.amount > 0 || !r.transfer.date.startsWith(v.month)),
  );
  return (
    <>
      {headline(v, totals.cashInMinor, totals.cashOutMinor)}
      <p className="hint">
        El flujo neto excluye los traspasos entre tus cuentas. Cada banco muestra todas sus entradas
        y salidas.
      </p>
      <div className="section-title">
        <h2>Por banco</h2>
      </div>
      <div className="account head">
        <span>Cuenta</span>
        <span>Distribución</span>
        <span>Entradas</span>
        <span>Salidas</span>
        <span>Flujo neto</span>
      </div>
      {banks.map((bank, i) => {
        const items = rows.filter((r) => r.bank === bank),
          plus = gross(items, 1),
          minus = gross(items, -1);
        return (
          <button key={bank} className="account" onClick={() => browse({ bank })}>
            <span className="name">
              <i style={bankColor(i)} />
              {bank}
            </span>
            <span className="splitbar">
              <i style={{ flex: plus, background: 'var(--hi)' }} />
              <i style={{ flex: minus }} />
            </span>
            <span className="money">
              <span className="sr-only">Entradas </span>
              {format(plus)}
            </span>
            <span className="money">
              <span className="sr-only">Salidas </span>
              {format(-minus)}
            </span>
            <span className={'money' + (plus >= minus ? ' positive' : '')}>
              <span className="sr-only">Flujo neto </span>
              {format(plus - minus, true)}
            </span>
            {icon('next', 16)}
          </button>
        );
      })}
      <div className="notes">
        <span>
          <i className="chip" style={{ background: 'var(--hi)' }} />
          Entradas
        </span>
        <span>
          <i className="chip" style={{ background: '#696d78' }} />
          Salidas
        </span>
      </div>
      {v.connections.length > 0 && <Connections items={v.connections} />}
      {pending.length > 0 && (
        <>
          <div className="section-title">
            <h2>Traspasos por confirmar</h2>
          </div>
          {list(
            pending.map((r) => ({
              ...r,
              name:
                r.amount > 0
                  ? r.transfer!.bank + ' → ' + r.bank
                  : r.bank + ' → ' + r.transfer!.bank,
            })),
          )}
        </>
      )}
      <div className="section-title">
        <h2>Traspasos entre cuentas</h2>
      </div>
      {list(rows.filter((r) => r.kind === 'transfer'))}
    </>
  );
}

export function bizum(v: View, query = '', onQuery?: (value: string) => void) {
  const rows = v.rows.filter((r) => r.bizum && r.kind !== 'transfer');
  const term = fold(query.trim());
  const visible = rows.filter((r) => matchesRow(r, term));
  const shared = v.rows.filter((r) => r.allocated > 0 && r.amount < 0);
  return (
    <>
      {headline(v, gross(rows, 1), gross(rows, -1), true)}
      <p className="hint">
        Los Bizum vinculados a una compra reducen su coste y quedan fuera de los ingresos.
      </p>
      <div className="section-title">
        <h2>Gastos compartidos</h2>
      </div>
      {!shared.length && <p className="hint">No hay compras con reembolsos vinculados este mes.</p>}
      {shared.map((r) => (
        <button className="share" key={r.index} onClick={() => v.open(r.index)}>
          <div>
            <b>{rowTitle(r)}</b>
            <small>
              {date(r.date)} · {r.bank}
            </small>
          </div>
          <div>
            <div className="splitbar">
              <i style={{ flex: r.allocated, background: 'var(--hi)' }} />
              <i style={{ flex: r.spend, background: '#696d78' }} />
            </div>
            <small>{v.money(r.allocated)} reembolsados</small>
          </div>
          <span>Tu parte &nbsp; {v.money(r.spend)}</span>
          {icon('next', 16)}
        </button>
      ))}
      <div className="section-title activity">
        <h2>Actividad</h2>
        {onQuery && (
          <label className="search">
            {icon('search')}
            <input
              type="search"
              autoComplete="off"
              aria-label="Buscar Bizum"
              placeholder="Buscar por persona o descripción"
              value={query}
              onChange={(e) => onQuery(e.target.value)}
            />
          </label>
        )}
      </div>
      {v.table(visible)}
    </>
  );
}
