import type { CSSProperties } from 'react';
import type { Report } from '../../server/dashboard';
import { daily, type Row } from './daily';
import { icon, type Icon } from './icons';

export const palette = ['#d6f781', '#aaafff', '#ffac85', '#70d6bd', '#efa6cf', '#f3d288'];
const symbols = new Map<string, Icon>([
  ['Casa', 'home'],
  ['Vivienda', 'home'],
  ['Supermercado', 'market'],
  ['Restauración', 'meal'],
  ['Transporte', 'bus'],
  ['Ocio', 'music'],
  ['Inversión', 'line'],
]);

export const bankColor = (bank: string) =>
  ({
    '--c': bank === 'Trade Republic' ? '#d3fb76' : bank === 'Revolut' ? '#70d6bd' : '#afacff',
  }) as CSSProperties;
export const sum = (rows: Row[], value: (row: Row) => number) =>
  rows.reduce((n, r) => n + value(r), 0);
export const gross = (rows: Row[], sign: number) => sum(rows, (r) => Math.max(0, sign * r.amount));
export const rowTitle = (r: Row) =>
  r.note || (r.person && r.bizum ? (r.amount < 0 ? 'Bizum a ' : 'Bizum de ') + r.person : r.name);
export const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
export function matchesRow(row: Row, term: string) {
  return fold(
    [row.name, row.person, row.note, row.category, row.bank, ...row.links.map((l) => l.note)].join(
      ' ',
    ),
  ).includes(term);
}
export const date = (iso: string) =>
  new Date(iso + 'T12:00:00').toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
const glyph = (r: Row) =>
  icon(
    r.bizum || r.kind === 'transfer'
      ? 'swap'
      : r.income
        ? 'in'
        : (symbols.get(r.category) ?? 'bag'),
    19,
  );

export function view(report: Report, hidden: boolean, open: (index: number) => void) {
  const { month, currency } = report;
  const colors = new Map(report.options.map((c) => [c.name, c.color]));
  const rows = hidden
    ? report.rows.map((r) => ({
        ...r,
        name: r.bizum ? 'Bizum' : r.kind === 'transfer' ? 'Traspaso propio' : 'Movimiento',
        person: null,
        note: null,
        links: r.links.map((link) => ({ ...link, note: null, person: null, purchase: undefined })),
      }))
    : report.rows;
  const monthName = new Date(month + '-01T12:00:00').toLocaleDateString('es-ES', { month: 'long' });
  const period = monthName[0]!.toUpperCase() + monthName.slice(1) + ' ' + month.slice(0, 4);
  const days = daily(month, rows);
  const banks = Array.from(new Set(rows.map((r) => r.bank))).sort((a, b) =>
    a.localeCompare(b, 'es'),
  );
  const categories = Array.from(
    Map.groupBy(rows, (r) => r.category),
    ([name, items]) => ({
      name,
      amount: sum(items, (r) => r.spend),
    }),
  ).sort((a, b) => b.amount - a.amount);
  const groups = categories.filter((g) => g.amount !== 0);
  const formatter = new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency,
    useGrouping: 'always',
  });
  const digits = formatter.resolvedOptions().maximumFractionDigits!;
  const unit = 10 ** digits;
  const inputAmount = (value: number) => (value / unit).toFixed(digits).replace('.', ',');
  function parseAmount(value: string) {
    if (!/^\d+(?:[,.]\d+)?$/.test(value)) return 0;
    const [whole, fraction = ''] = value.split(/[,.]/);
    if (fraction.length > digits) return 0;
    const result = Number(whole + fraction.padEnd(digits, '0'));
    return Number.isSafeInteger(result) ? result : 0;
  }
  const format = (value: number, signed = false) =>
    hidden ? '••••' : (signed && value > 0 ? '+' : '') + formatter.format(value / unit);
  const money = (value: number, signed = false) => (
    <strong className={'money' + (value > 0 && signed ? ' positive' : '')}>
      {format(value, signed)}
    </strong>
  );
  const empty = <p className="noitems">Sin movimientos</p>;
  const list = (items: Row[]) =>
    items.length
      ? items.map((r) => (
          <button key={r.index} className="entry" onClick={() => open(r.index)}>
            <span className="glyph">{glyph(r)}</span>
            <span>
              <b>{rowTitle(r)}</b>
              <small>
                {date(r.date)} ·{' '}
                {r.note && r.person
                  ? r.person
                  : r.allocated && r.amount < 0
                    ? 'Tu parte ' + format(r.spend)
                    : r.bank}
              </small>
            </span>
            {money(r.amount, true)}
            {icon('next', 14)}
          </button>
        ))
      : empty;
  const table = (items: Row[], selection?: { refs: string[]; toggle: (ref: string) => void }) =>
    items.length ? (
      <>
        <div className="row head">
          <span>Movimiento</span>
          <span>Categoría</span>
          <span>Cuenta</span>
          <span>Fecha</span>
          <span>Importe</span>
        </div>
        {items.map((r) => (
          <button
            key={r.index}
            className="row"
            disabled={!!selection && !r.editable}
            aria-pressed={selection?.refs.includes(r.ref)}
            onClick={() => (selection ? selection.toggle(r.ref) : open(r.index))}
          >
            <span className="concept">
              {selection ? <span className="tickbox" aria-hidden="true" /> : glyph(r)}
              <span>
                <b>{rowTitle(r)}</b>
                {r.note && <small className="origin">{r.person ?? r.name}</small>}
                <small className="mobile">
                  {date(r.date)} · {r.bank}
                </small>
              </span>
            </span>
            <span className="category">
              <i
                style={{
                  background:
                    colors.get(r.category) ??
                    palette[categories.findIndex((g) => g.name === r.category) % palette.length],
                }}
              />
              {r.category}
            </span>
            <span className="muted">{r.bank}</span>
            <span className="muted">{date(r.date)}</span>
            {money(r.amount, true)}
            {!selection && icon('next', 15)}
          </button>
        ))}
      </>
    ) : (
      empty
    );
  return {
    ...report,
    pairs: hidden ? undefined : report.pairs,
    pending: hidden ? undefined : report.pending,
    colors,
    rows,
    period,
    monthName,
    days,
    banks,
    groups,
    categories,
    format,
    inputAmount,
    parseAmount,
    unit,
    money,
    list,
    table,
    open,
  };
}

export type View = ReturnType<typeof view>;
export function categoryStyle(index: number, ratio: number, color?: string | null) {
  return {
    '--c': color ?? palette[index % palette.length],
    '--frac': Math.abs(ratio) * 100 + '%',
  } as CSSProperties;
}
