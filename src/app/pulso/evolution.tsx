import { useEffect, useState } from 'react';
import type { EvolutionMonth } from '../../server/dashboard';
import { icon } from './icons';
import { calendar, categoryPairs, moveMonth, monthIndex, type Pair } from './evolution-data';
import { ChartControls, name, period, Plot } from './monthly-chart';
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
            <ChartControls
              duration={duration}
              line={line}
              setLine={setLine}
              resize={(n) => {
                setDuration(n);
                if (monthIndex(history.at(-1)!.month) - monthIndex(b.month) >= n)
                  choose(history.at(-1)!.month);
              }}
            />
          </div>
          {!hidden && (
            <Plot
              months={months.map(({ month, row }) => ({ month, value: row?.[metric] }))}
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
