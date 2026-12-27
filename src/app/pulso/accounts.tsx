import type { LinkEdit, SourceEdit } from '../../server/dashboard';
import { useState } from 'react';
import { bankColor, date, gross, type View } from './report';
import { calendar, monthIndex } from './evolution-data';
import { ChartControls, name, period, Plot } from './monthly-chart';
import { icon } from './icons';
import { Connections } from './views';
import './accounts.css';

type Props = {
  v: View;
  review?: { saving: boolean; error: string; persist: (edit: SourceEdit | LinkEdit) => void };
  hidden: boolean;
  detail: boolean;
  selected: string;
  inspect: (bank: string, month?: string) => void;
  browse: (bank: string) => void;
};

function model(v: View) {
  const previous = v.months.find((m) => monthIndex(m) === monthIndex(v.month) - 1);
  return v.holdings!.map(({ bank, series }) => {
    const rows = v.rows.filter((r) => r.bank === bank);
    const incoming = gross(rows, 1),
      outgoing = gross(rows, -1);
    const point = series[v.month];
    const before = previous ? series[previous]?.amount : undefined;
    const history = v.months.toReversed().map((month) => ({ month, value: series[month]?.amount }));
    return {
      bank,
      series,
      point,
      before,
      previous,
      rows,
      incoming,
      outgoing,
      net: incoming - outgoing,
      history,
    };
  });
}

type Account = ReturnType<typeof model>[number];
const sources = {
  statement: 'Extracto',
  booked: 'Contable',
  available: 'Disponible',
  bank: 'Banco',
  mixed: 'Varios saldos',
};
function stamp(point: Account['point']) {
  return point
    ? sources[point.source] + (point.observed ? ' · Captura ' : ' · ') + date(point.date)
    : 'Sin saldo registrado';
}
function badge(bank: string) {
  return (
    <span aria-hidden="true" className="seal" style={bankColor(bank)}>
      {bank === 'imagin'
        ? 'im'
        : bank
            .split(' ')
            .map((s) => s[0])
            .join('')}
    </span>
  );
}

function Change({ v, amount, previous }: { v: View; amount?: number; previous?: string }) {
  return (
    <div className="deltaText">
      {amount !== undefined && previous ? (
        <>
          {v.money(amount, true)} frente a {name(previous).toLowerCase()}
        </>
      ) : previous ? (
        'Faltan saldos para comparar con ' + name(previous).toLowerCase()
      ) : (
        'Sin datos del mes anterior'
      )}
    </div>
  );
}

function Allocation({
  data,
  v,
  inspect,
  hidden,
}: { data: Account[] } & Pick<Props, 'v' | 'inspect' | 'hidden'>) {
  const [active, hover] = useState('');
  const known = data.filter((a) => a.point);
  const partial = known.length !== data.length;
  const total = known.reduce((n, a) => n + a.point!.amount, 0);
  const compare = !partial && data.every((a) => a.before !== undefined);
  const change = compare ? total - data.reduce((n, a) => n + a.before!, 0) : undefined;
  const chart = total > 0 && known.every((a) => a.point!.amount >= 0);
  const shares = chart ? known.map((a) => (100 * a.point!.amount) / total) : [];
  return (
    <section className="allocation">
      <div aria-live="polite">
        <div className="cap">
          {partial && known.length ? 'Saldo parcial' : 'Saldo total'} · {v.currency}
        </div>
        {known.length ? (
          <strong className="big money">{v.format(total)}</strong>
        ) : (
          <h2>Sin saldos registrados</h2>
        )}
        {known.length > 0 && <Change v={v} amount={change} previous={data[0]?.previous} />}
        <small>
          {partial
            ? 'Datos de ' + known.length + ' de ' + data.length + ' bancos'
            : 'Último saldo de cada banco en ' + v.monthName}
        </small>
      </div>
      <div className="distribution">
        {!hidden && chart && (
          <div className="wheel" aria-hidden="true">
            <svg viewBox="0 0 184 184">
              {known.map(({ bank }, i) => {
                const share = shares[i]!;
                const gap = known.length === 1 ? 0 : Math.min(0.75, share / 3);
                return (
                  share > 0 && (
                    <circle
                      key={bank}
                      r="76"
                      cx="92"
                      cy="92"
                      fill="none"
                      style={bankColor(bank)}
                      stroke="var(--c)"
                      strokeWidth={active === bank ? 21 : 17}
                      opacity={active && active !== bank ? 0.45 : 1}
                      pathLength="100"
                      strokeDasharray={share - gap + ' 100'}
                      strokeDashoffset={-shares.slice(0, i).reduce((n, x) => n + x, 0)}
                    />
                  )
                );
              })}
            </svg>
            <div>
              <b>{known.length}</b>
              <small>{known.length === 1 ? 'banco' : 'bancos'}</small>
            </div>
          </div>
        )}
        <div className="legend">
          {data.map(({ bank, point }) => (
            <button
              key={bank}
              style={bankColor(bank)}
              onClick={() => inspect(bank)}
              onMouseEnter={() => hover(bank)}
              onMouseLeave={() => hover('')}
              onFocus={() => hover(bank)}
              onBlur={() => hover('')}
            >
              <i className="chip" />
              {bank}
              <b className="money">
                {!point
                  ? 'Sin datos'
                  : hidden || !chart
                    ? v.format(point.amount)
                    : ((100 * point.amount) / total).toLocaleString('es-ES', {
                        maximumFractionDigits: 1,
                      }) + ' %'}
              </b>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function Coverage({ data, v, inspect }: { data: Account[] } & Pick<Props, 'v' | 'inspect'>) {
  const year = v.month.slice(0, 4);
  const months = Array.from({ length: 12 }, (_, i) => year + '-' + String(i + 1).padStart(2, '0'));
  const types = new Set(
    data.flatMap(({ series }) =>
      months.flatMap((m) => (series[m] ? [sources[series[m].source]] : [])),
    ),
  );
  return (
    <section>
      <h2>Histórico de saldos</h2>
      <div className="coverage">
        <span>
          {year} · {v.currency}
        </span>
        {months.map((m) => (
          <span key={m}>{name(m)[0]}</span>
        ))}
        {data.map(({ bank, series }) => (
          <div key={bank} style={bankColor(bank)}>
            <b>{bank}</b>
            {months.map((m) => {
              const point = series[m];
              const label = [bank, period(m).toLowerCase(), v.currency, stamp(point)].join(' · ');
              return (
                <button
                  key={m}
                  title={label}
                  aria-label={label}
                  disabled={!point}
                  aria-pressed={v.month === m}
                  onClick={() => inspect(bank, m)}
                >
                  <i>{point && sources[point.source][0]}</i>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <small>
        {types.size ? (
          <>
            {Array.from(types, (type) => type[0] + ' · ' + type).join(' / ')}
            <br />
            Selecciona una letra para ver el detalle. Las celdas vacías indican que falta el saldo.
          </>
        ) : (
          'Sin saldos registrados este año para esta moneda.'
        )}
      </small>
    </section>
  );
}

function Transfers({ v }: { v: View }) {
  const pending = v.rows.filter(
    (r) => r.transfer && (r.amount > 0 || !r.transfer.date.startsWith(v.month)),
  );
  const transfers = v.rows.filter(
    (r) =>
      r.kind === 'transfer' &&
      (r.amount < 0 ||
        (r.links[0]?.index == null && !r.ownTransfer?.otherDate?.startsWith(v.month))),
  );
  function list(items: View['rows']) {
    return v.list(
      items.map((r) => {
        const other = r.transfer?.bank ?? r.links[0]?.bank ?? r.ownTransfer?.bank;
        return other
          ? {
              ...r,
              note: null,
              name: r.amount > 0 ? other + ' → ' + r.bank : r.bank + ' → ' + other,
            }
          : r;
      }),
    );
  }
  return (
    <section>
      {pending.length > 0 && (
        <>
          <h2>Traspasos por confirmar</h2>
          {list(pending)}
        </>
      )}
      <h2>Traspasos propios</h2>
      {list(transfers)}
    </section>
  );
}

function Review({ v, review }: Pick<Props, 'v' | 'review'>) {
  const { pairs = [], pending = [] } = v;
  if (!review || (!pairs.length && !pending.length)) return null;
  const { saving, error, persist } = review;
  return (
    <section className="link-editor review">
      <h2>Por revisar · {pending.length + pairs.length}</h2>
      <p>
        Comprueba las coincidencias de {v.monthName} en tu banco. Si tienes dudas, déjalas
        pendientes.
      </p>
      {pending.map(({ ref, statement, ordinal, indices }, i) => {
        const row = v.rows[indices[0]!]!;
        return (
          <details key={ref}>
            <summary>
              {statement ? 'Extracto' : 'Banco'} {i + 1} · {row.bank} · {date(row.date)} ·{' '}
              {v.format(row.amount, true)}
            </summary>
            <p>
              {ordinal && <>Movimiento {ordinal} del día en el extracto. </>}
              Vincula el registro a un movimiento ya contabilizado. Su clasificación automática
              puede cambiar.
            </p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const entry = String(new FormData(event.currentTarget).get('entry'));
                persist({ action: 'match', month: v.month, source: ref, entry });
              }}
            >
              <label>
                Movimiento correspondiente
                <select defaultValue="" required name="entry">
                  <option value="" disabled>
                    Elige un movimiento
                  </option>
                  {indices.map((index) => {
                    const r = v.rows[index]!;
                    return (
                      <option key={r.ref} value={r.ref}>
                        {index + 1}. {r.note || r.name} · {r.category}
                      </option>
                    );
                  })}
                </select>
              </label>
              <button className="confirm" disabled={saving}>
                Vincular registro
              </button>
            </form>
          </details>
        );
      })}
      {pairs.length > 0 && (
        <details>
          <summary>Posibles traspasos · {pairs.length}</summary>
          <p>
            Elige el cargo y el abono correspondientes. Ambos quedarán fuera de los ingresos y
            gastos.
          </p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const selected = new FormData(event.currentTarget).get('pair');
              const pair = pairs.find((p) => p.debit.ref + p.credit.ref === selected);
              if (pair)
                persist({
                  action: 'pair',
                  month: pair.credit.date.slice(0, 7),
                  purchaseMonth: pair.debit.date.slice(0, 7),
                  credit: pair.credit.ref,
                  debit: pair.debit.ref,
                  amount: pair.amount,
                });
            }}
          >
            {pairs.map(({ debit, credit, amount }, i) => (
              <label className="check" key={debit.ref + credit.ref}>
                <input type="radio" name="pair" value={debit.ref + credit.ref} required />
                <span>
                  {i + 1}. {v.format(amount)} · {debit.bank}{' '}
                  <time dateTime={debit.date}>({date(debit.date)})</time> → {credit.bank}{' '}
                  <time dateTime={credit.date}>({date(credit.date)})</time>
                  <small>
                    {debit.name} → {credit.name}
                  </small>
                </span>
              </label>
            ))}
            <button className="confirm" disabled={saving}>
              Confirmar pareja
            </button>
          </form>
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function Overview({ data, v, browse, inspect, hidden, review }: { data: Account[] } & Props) {
  const [activity, toggle] = useState(false);
  const t = v.totals;
  return (
    <>
      <Allocation {...{ data, v, inspect, hidden }} />
      <div className="between cut">
        <h2>Por banco</h2>
        <div className="options" role="group" aria-label="Desglose por banco">
          <button aria-pressed={!activity} onClick={() => toggle(false)}>
            Saldos
          </button>
          <button aria-pressed={activity} onClick={() => toggle(true)}>
            Actividad
          </button>
        </div>
      </div>
      {activity && (
        <div className="headline">
          {(
            [
              ['Flujo neto', t.cashFlowMinor],
              ['Entradas', t.cashInMinor],
              ['Salidas', -t.cashOutMinor || 0],
            ] as const
          ).map(([label, amount]) => (
            <div className="stat" key={label}>
              <small>{label}</small>
              {v.money(amount)}
            </div>
          ))}
        </div>
      )}
      <div className="bookRow labels" aria-hidden="true">
        <span>Cuenta</span>
        <span>Entradas</span>
        <span>Salidas</span>
        <span>{activity ? 'Saldo' : 'Flujo neto'}</span>
        <span>{activity ? 'Flujo neto' : 'Saldo'}</span>
      </div>
      {data.map((a) => {
        const { bank, point, incoming, outgoing, net, rows } = a;
        return (
          <button
            key={bank}
            className="bookRow"
            style={bankColor(bank)}
            onClick={() => (activity ? browse(bank) : inspect(bank))}
            disabled={activity && !rows.length}
          >
            <span className="bankName">
              {badge(bank)}
              <span>
                {bank}
                <small>
                  {activity
                    ? rows.length
                      ? rows.length + ' ' + (rows.length === 1 ? 'movimiento' : 'movimientos')
                      : 'Sin movimientos'
                    : stamp(point)}
                </small>
              </span>
            </span>
            <span className="money">
              <span className="sr-only">Entradas </span>
              {v.format(incoming)}
            </span>
            <span className="money">
              <span className="sr-only">Salidas </span>
              {v.format(-outgoing || 0)}
            </span>
            <span>
              {activity ? (
                point ? (
                  v.money(point.amount)
                ) : (
                  'Sin datos'
                )
              ) : (
                <>
                  <span className="sr-only">Flujo neto </span>
                  {v.money(net, true)}
                </>
              )}
            </span>
            <span className="hold money">
              <span className="sr-only">{activity ? 'Flujo neto' : 'Saldo'} </span>
              {activity ? v.format(net, true) : point ? v.format(point.amount) : 'Sin datos'}
              <small>
                {activity
                  ? v.format(incoming) + ' / ' + v.format(-outgoing || 0)
                  : v.format(net, true)}
              </small>
            </span>
            {icon('next', 16)}
          </button>
        );
      })}
      <small className="accountNote">
        Cada banco incluye sus traspasos. El flujo conjunto los excluye.
      </small>
      {!hidden && <Review v={v} review={review} />}
      <div className="accountPair">
        <Transfers v={v} />
        <Coverage {...{ v, data, inspect }} />
      </div>
      {v.connections.length > 0 && <Connections items={v.connections} />}
    </>
  );
}

function Spark({ history }: Pick<Account, 'history'>) {
  const last = calendar(history, history.at(-1)!.month, 6).map(({ month, row }) => ({
    month,
    value: row?.value,
  }));
  const points = last.flatMap(({ value, month }) =>
    value === undefined ? [] : [{ value, index: monthIndex(month) - monthIndex(last[0]!.month) }],
  );
  if (points.length < 2) return null;
  const low = Math.min(...points.map((p) => p.value));
  const range = Math.max(1, ...points.map((p) => p.value - low));
  const path = points
    .map(
      ({ index, value }, i) =>
        (points[i - 1]?.index === index - 1 ? 'L' : 'M') +
        index * 14 +
        ' ' +
        (24 - (20 * (value - low)) / range),
    )
    .join(' ');
  return (
    <svg viewBox="0 0 72 28" width="72" height="28" aria-hidden="true">
      <path d={path} fill="none" stroke="var(--c)" strokeWidth="1.7" />
    </svg>
  );
}

export function Accounts(props: Props) {
  const { v, detail, selected, inspect, browse, hidden } = props;
  const [duration, resize] = useState(12);
  const [line, setLine] = useState(true);
  const data = model(v);
  if (!detail)
    return (
      <div className="wallet evo">
        <Overview data={data} {...props} />
      </div>
    );
  const a = data.find((item) => item.bank === selected) ?? data[0]!;
  const { bank, point, before, previous, rows, incoming, outgoing, net, history } = a;
  const delta = point && before !== undefined ? point.amount - before : undefined;
  const months = calendar(history, v.month, duration).map(({ month, row }) => ({
    month,
    value: row?.value,
  }));
  const count = months.filter((m) => m.value !== undefined).length;
  return (
    <div className="wallet evo">
      <div className="bankPicker" role="group" aria-label="Banco">
        {data.map((item) => (
          <button
            key={item.bank}
            style={bankColor(item.bank)}
            aria-pressed={bank === item.bank}
            onClick={() => inspect(item.bank)}
          >
            {badge(item.bank)}
            <span>
              {item.bank}
              <b className="money">{item.point ? v.format(item.point.amount) : 'Sin datos'}</b>
            </span>
            {!hidden && <Spark history={item.history} />}
          </button>
        ))}
      </div>
      <div className="bankDetail" style={bankColor(bank)}>
        <div className="between hero">
          <div aria-live="polite">
            <div className="cap">
              Saldo de {bank} · {v.currency}
            </div>
            {point ? (
              <>
                <strong className="big money">{v.format(point.amount)}</strong>
                <Change v={v} amount={delta} previous={previous} />
              </>
            ) : (
              <h2>Sin saldo registrado en {v.monthName}</h2>
            )}
          </div>
          {!hidden && <ChartControls {...{ line, setLine, duration, resize }} />}
        </div>
        {!hidden && count > 0 && (
          <Plot
            months={months}
            line={line}
            selected={v.month}
            choose={(month) => inspect(bank, month)}
            view={v}
          />
        )}
        <small>
          {stamp(point)}
          {!hidden &&
            count < months.length &&
            (count
              ? ' · Los huecos indican meses sin saldo registrado'
              : ' · Sin saldos en este periodo')}
        </small>
      </div>
      <div className="accountPair cut">
        <section>
          <h2>{name(v.month)} en cifras</h2>
          <div className="item">
            Saldo del mes anterior{' '}
            {before === undefined ? <small>Sin datos</small> : v.money(before)}
          </div>
          <div className="item">Entradas {v.money(incoming)}</div>
          <div className="item">Salidas {v.money(-outgoing || 0)}</div>
          <div className="item">Flujo neto {v.money(net, true)}</div>
          <div className="item">
            <b>Saldo</b>
            {point ? v.money(point.amount) : <small>Sin datos</small>}
          </div>
          {delta !== undefined && delta !== net && (
            <small>
              La variación entre los saldos registrados difiere del flujo contabilizado del mes.
            </small>
          )}
        </section>
        <section>
          <div className="between">
            <h2>Últimos movimientos</h2>
            {!!rows.length && (
              <button className="textlink" onClick={() => browse(bank)}>
                Ver todos {icon('arrow', 16)}
              </button>
            )}
          </div>
          {v.list(rows.slice(0, 3))}
        </section>
      </div>
    </div>
  );
}
