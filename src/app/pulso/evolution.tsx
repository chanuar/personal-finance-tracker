import { Fragment, useEffect, useState } from 'react';
import type { EvolutionMonth } from '../../server/dashboard';
import { icon } from './icons';
import { calendar, categoryPairs, moveMonth, monthIndex, type Pair } from './evolution-data';
import { scale } from './daily';
import type { View } from './report';
import './evolution.css';

const metrics = [
  ['incomeMinor', 'Ingresos', 'in'],
  ['expensesMinor', 'Gastos', 'up'],
  ['savingsMinor', 'Ahorro', 'line'],
  ['cashFlowMinor', 'Flujo neto', 'swap'],
] as const;
type Metric = (typeof metrics)[number][0];
type Money = Pick<View, 'format' | 'unit' | 'money'>;

const long = new Intl.DateTimeFormat('es-ES', { month: 'long' });
function name(month: string) {
  const label = long.format(new Date(month + '-01T12:00:00'));
  return label[0]!.toUpperCase() + label.slice(1);
}
const period = (month: string) => name(month) + ' de ' + month.slice(0, 4);

function Plot({
  months,
  metric,
  line,
  selected,
  choose,
  view,
}: {
  months: ReturnType<typeof calendar>;
  metric: Metric;
  line: boolean;
  selected: string;
  choose: (month: string) => void;
  view: Money;
}) {
  const values = months.map(({ row }) => row?.[metric] ?? 0);
  const { ticks, zero, points } = scale(values);
  const base = 100 - zero;
  const compact = new Intl.NumberFormat('es-ES', { notation: 'compact', maximumFractionDigits: 2 });
  const paths: { start: number; path: string }[] = [];
  for (const [i, { x, y }] of points.entries()) {
    if (!months[i]!.row) continue;
    if (!months[i - 1]?.row) paths.push({ start: x, path: 'M' + x + ' ' + y });
    else paths.at(-1)!.path += ' L' + x + ' ' + y;
  }
  return (
    <div className="axes" role="group" aria-label="Seleccionar mes">
      {ticks.map((value, i) => (
        <div
          key={value}
          className="gridline"
          aria-hidden="true"
          style={{ bottom: (100 * i) / (ticks.length - 1) + '%' }}
        >
          <span>{compact.format(value / view.unit)}</span>
        </div>
      ))}
      {line && (
        <svg
          className="chartSvg"
          viewBox="0 0 1000 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <defs>
            <linearGradient id="wash" x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="#d3fb76" stopOpacity=".19" />
              <stop offset="1" stopColor="#d3fb76" stopOpacity=".005" />
            </linearGradient>
          </defs>
          {paths.map(({ start, path }) => (
            <g key={start}>
              <path d={path + ' V' + base + ' H' + start + ' Z'} fill="url(#wash)" />
              <path
                d={path}
                fill="none"
                stroke="var(--hi)"
                strokeWidth="2.8"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            </g>
          ))}
        </svg>
      )}
      {months.map(({ month, row }, i) => {
        const { x, y } = points[i]!;
        const label = name(month);
        const text = row ? view.format(values[i]!) : 'Sin datos';
        return (
          <Fragment key={month}>
            <button
              className="slot"
              disabled={!row}
              aria-label={period(month) + ' · ' + text}
              aria-pressed={month === selected}
              onClick={() => choose(month)}
              style={{ left: (100 * i) / months.length + '%', width: 100 / months.length + '%' }}
            >
              {row && (
                <span className="inner">
                  {line ? (
                    <span className="dot" style={{ top: y + '%' }} />
                  ) : (
                    <span
                      className={'bar' + (y > base ? ' negative' : '')}
                      style={{ top: Math.min(y, base) + '%', height: Math.abs(y - base) + '%' }}
                    />
                  )}
                </span>
              )}
              {label[0]}
              <span className={months.length > 7 ? 'abbr' : ''}>{label.slice(1, 3)}</span>
            </button>
            <span
              className="peek"
              aria-hidden="true"
              style={{ top: y + '%', left: 'clamp(50px,' + x / 10 + '%,calc(100% - 50px))' }}
            >
              {text}
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}

function MonthPicker({
  row,
  side,
  change,
  view,
}: {
  row: EvolutionMonth;
  side: string;
  change: (direction: number) => void;
  view: Money;
}) {
  const label = name(row.month);
  return (
    <section>
      <div className="pick" role="group" aria-label={side}>
        <button onClick={() => change(-1)} aria-label={'Anterior a ' + period(row.month)}>
          {icon('prev', 19)}
        </button>
        <span aria-live="polite">
          {label.slice(0, 3)}
          <span className="longMonth">{label.slice(3)}</span>
          <small>{row.month.slice(0, 4)}</small>
        </span>
        <button onClick={() => change(1)} aria-label={'Siguiente a ' + period(row.month)}>
          {icon('next', 19)}
        </button>
      </div>
      <b className="big money">{view.format(row.savingsMinor)}</b>
      <small>Ahorro mensual</small>
    </section>
  );
}

function Comparison({
  a,
  b,
  view,
  hidden,
  change,
}: {
  a: EvolutionMonth;
  b: EvolutionMonth;
  view: Money;
  hidden: boolean;
  change: (first: boolean, direction: number) => void;
}) {
  function rows(title: string, data: Pair[]) {
    const max = Math.max(1, ...data.flatMap(([, x, y]) => [Math.abs(x), Math.abs(y)]));
    const width = (value: number) => (hidden ? '0' : (100 * Math.abs(value)) / max + '%');
    return (
      <section className="comparison">
        <h2>{title}</h2>
        {!data.length && <p className="hint">Sin gastos en estos meses.</p>}
        {data.map(([label, x, y]) => (
          <div className="compareRow" key={label}>
            {view.money(x)}
            <i style={{ width: width(x) }} />
            <b>{label}</b>
            <i style={{ width: width(y) }} />
            {view.money(y)}
          </div>
        ))}
      </section>
    );
  }
  const saved = b.savingsMinor - a.savingsMinor;
  const delta = (amount: number, kind: string) =>
    amount === 0 ? (
      'los mismos ' + kind
    ) : (
      <>
        {view.money(Math.abs(amount))} {amount > 0 ? 'más' : 'menos'} de {kind}
      </>
    );
  return (
    <>
      <div className="versus">
        <MonthPicker row={a} side="Primer mes" view={view} change={(d) => change(true, d)} />
        <MonthPicker row={b} side="Segundo mes" view={view} change={(d) => change(false, d)} />
      </div>
      {!hidden && (
        <p className="above deltaText" aria-live="polite">
          En {period(b.month).toLowerCase()} ahorraste{' '}
          {saved === 0 ? (
            'lo mismo'
          ) : (
            <>
              <b className={saved > 0 ? 'positive' : ''}>{view.format(Math.abs(saved))}</b>{' '}
              {saved > 0 ? 'más' : 'menos'}
            </>
          )}{' '}
          que en {period(a.month).toLowerCase()}, con{' '}
          {delta(b.incomeMinor - a.incomeMinor, 'ingresos')} y{' '}
          {delta(b.expensesMinor - a.expensesMinor, 'gastos')}.
        </p>
      )}
      {rows('Balance del mes', [
        ['Ingresos', a.incomeMinor, b.incomeMinor],
        ['Gastos', a.expensesMinor, b.expensesMinor],
        ['Flujo neto', a.cashFlowMinor, b.cashFlowMinor],
      ])}
      {rows('Cambios por categoría', categoryPairs(a, b))}
    </>
  );
}

type Props = {
  view: View;
  version: number;
  hidden: boolean;
  compare: boolean;
  onCompare: () => void;
  open: (month: string) => void;
};
export default function Evolution({ view, version, hidden, compare, onCompare, open }: Props) {
  const { currency, format } = view;
  const [history, setHistory] = useState<EvolutionMonth[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, choose] = useState(view.month);
  const [other, selectOther] = useState('');
  const [duration, setDuration] = useState(12);
  const [metric, setMetric] = useState<Metric>('savingsMinor');
  const [line, setLine] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/dashboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currency, evolution: true }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) {
          setHistory(data);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [currency, version, retry]);
  if (failed)
    return (
      <p role="alert">
        No se pudo actualizar la evolución.{' '}
        <button className="textlink" onClick={() => setRetry(retry + 1)}>
          Reintentar
        </button>
      </p>
    );
  if (!history) return <p role="status">Cargando evolución…</p>;
  if (!history.length) return <p className="hint">Sin movimientos en esta divisa.</p>;
  const b = history.find((row) => row.month === selected) ?? history.at(-1)!;
  const index = history.indexOf(b);
  const previous = history[index - 1];
  const a = history.find((row) => row.month === other && row !== b) ?? previous ?? history[1];
  const months = calendar(history, b.month, duration);
  const title = metrics.find(([id]) => id === metric)![1];
  const gap =
    previous && monthIndex(b.month) - monthIndex(previous.month) === 1
      ? b[metric] - previous[metric]
      : undefined;
  const now = new Date();
  const current = (compare && a ? [a, b] : [b]).find(
    (r) => monthIndex(r.month) === now.getFullYear() * 12 + now.getMonth(),
  );
  return (
    <div className="evo">
      {compare ? (
        a ? (
          <Comparison
            a={a}
            b={b}
            view={view}
            hidden={hidden}
            change={(first, direction) => {
              const [left, right] = moveMonth(history, a, b, first, direction);
              selectOther(left);
              choose(right);
            }}
          />
        ) : (
          <p className="hint">Hace falta otro mes con movimientos en {currency} para comparar.</p>
        )
      ) : (
        <>
          <div className="between hero">
            <div aria-live="polite">
              <div className="cap">
                {title} de {period(b.month).toLowerCase()}
              </div>
              <strong className="big money">{format(b[metric])}</strong>
              <div className="deltaText">
                {gap !== undefined && previous ? (
                  <>
                    <b
                      className={
                        !hidden && gap * (metric === 'expensesMinor' ? -1 : 1) > 0 ? 'positive' : ''
                      }
                    >
                      {format(gap, true)}
                    </b>{' '}
                    frente a {name(previous.month).toLowerCase()}
                  </>
                ) : previous ? (
                  'Sin datos del mes anterior'
                ) : (
                  'Primer mes con datos'
                )}
              </div>
            </div>
            <div className="inline periods">
              {[3, 6, 12].map((n) => (
                <button
                  key={n}
                  aria-pressed={duration === n}
                  onClick={() => {
                    setDuration(n);
                    if (monthIndex(history.at(-1)!.month) - monthIndex(b.month) >= n)
                      choose(history.at(-1)!.month);
                  }}
                >
                  {n} meses
                </button>
              ))}
              <div className="options shape" role="group" aria-label="Tipo de gráfico">
                {['Barras', 'Líneas'].map((label, i) => (
                  <button
                    key={label}
                    aria-label={label}
                    title={label}
                    aria-pressed={line === !!i}
                    onClick={() => setLine(!!i)}
                  >
                    {icon(i ? 'curve' : 'bars')}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {!hidden && (
            <Plot
              months={months}
              metric={metric}
              line={line}
              selected={b.month}
              choose={choose}
              view={view}
            />
          )}
          <div className="between foot">
            <h2>{name(b.month)} en cifras</h2>
            {a && (
              <button
                className="textlink"
                onClick={() => {
                  selectOther('');
                  onCompare();
                }}
              >
                Comparar meses {icon('arrow', 17)}
              </button>
            )}
          </div>
          <div className="figures">
            {metrics.map(([id, label, symbol]) => (
              <button
                className="metric"
                key={id}
                onClick={() => setMetric(id)}
                aria-pressed={metric === id}
              >
                <span>
                  {icon(symbol, 16)}
                  {label}
                </span>
                {view.money(b[id])}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="hintLine">
        <span>
          {currency} · Traspasos propios excluidos
          {current ? ' · ' + name(current.month) + ' en curso' : ''}
          {!compare && months.some((m) => !m.row) ? ' · Los huecos indican meses sin datos' : ''}
        </span>
        <button className="textlink" onClick={() => open(b.month)}>
          Ver {name(b.month).toLowerCase()} {icon('arrow', 17)}
        </button>
      </div>
    </div>
  );
}
