import { useState, type CSSProperties } from 'react';
import { scale, type daily, type Metric } from './daily';
import { icon } from './icons';

const metrics = { variable: 'Sin vivienda', spend: 'Total', flow: 'Flujo neto' } as const;

function trace(points: ReturnType<typeof scale>['points'], base: number) {
  const first = points[0]!;
  let path = `M${first.x} ${first.y}`;
  for (let i = 1; i < points.length; i++) {
    const { x, y } = points[i]!,
      prev = points[i - 1]!,
      s = (x - prev.x) * 0.34;
    path += ` C${prev.x + s} ${prev.y} ${x - s} ${y} ${x} ${y}`;
  }
  return (
    <svg className="trace" aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">
      <defs>
        <linearGradient id="wash" x1="0" x2="0" y1="0" y2="1">
          <stop stopColor="#cdf87a" stopOpacity=".16" />
          <stop offset="1" stopColor="#cdf87a" stopOpacity=".012" />
        </linearGradient>
        <clipPath id="negative">
          <rect x="-5" width="1010" y={base} height="105" />
        </clipPath>
      </defs>
      <path d={`${path} L${points.at(-1)!.x} ${base} H${first.x}Z`} fill="url(#wash)" />
      <path
        d={path}
        stroke="#cdf87a"
        strokeLinecap="round"
        strokeWidth="2.6"
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
      {base < 100 && (
        <path
          d={path}
          clipPath="url(#negative)"
          stroke="#ffac85"
          strokeLinecap="round"
          strokeWidth="2.6"
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
      )}
    </svg>
  );
}

export default function Chart({
  days,
  month,
  format,
  unit,
  open,
}: {
  days: ReturnType<typeof daily>;
  month: string;
  format: (value: number) => string;
  unit: number;
  open: (day: number, metric: Metric) => void;
}) {
  const [metric, setMetric] = useState<Metric>('variable');
  const [line, setLine] = useState(false);
  const [hot, setHot] = useState<number | null>(null);
  const [tab, setTab] = useState(0);
  const values = days.map((day) => day[metric]);
  const { ticks, zero, points } = scale(values);
  const label = (index: number) => `${index + 1} de ${month}`;
  const compact = new Intl.NumberFormat('es-ES', { notation: 'compact', maximumFractionDigits: 3 });
  const average = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
  return (
    <>
      <div className="graph-head">
        <div className="readout">
          <h2>{metric === 'flow' ? 'Flujo diario' : 'Gasto diario'}</h2>
          <span>
            {hot === null ? 'Media diaria' : label(hot)}
            <b className="money">{format(hot === null ? average : values[hot]!)}</b>
          </span>
        </div>
        <div className="graph-controls">
          <div className="options" role="group" aria-label="Métrica">
            {(Object.keys(metrics) as Metric[]).map((k) => (
              <button key={k} aria-pressed={metric === k} onClick={() => setMetric(k)}>
                {metrics[k]}
              </button>
            ))}
          </div>
          <div className="options shape" role="group" aria-label="Tipo de gráfico">
            {['Barras', 'Líneas'].map((name, i) => (
              <button
                key={name}
                aria-pressed={line === !!i}
                title={name}
                aria-label={name}
                onClick={() => setLine(!!i)}
              >
                {icon(i ? 'curve' : 'bars')}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className={'hist' + (line ? ' linear' : '')}>
        {ticks.map((v, i) => (
          <div
            key={i}
            className={'tick' + (v === 0 ? ' zero' : '')}
            style={{ bottom: (100 * i) / (ticks.length - 1) + '%' }}
          >
            <span>{compact.format(v / unit)}</span>
          </div>
        ))}
        {line && trace(points, 100 - zero)}
        <div
          className="points"
          role="group"
          aria-label="Datos diarios. Usa las flechas para cambiar de día"
          style={{ '--base': zero + '%' } as CSSProperties}
          onPointerLeave={() => setHot(null)}
        >
          {points.map(({ y }, i) => {
            const v = values[i]!;
            return (
              <button
                key={i}
                aria-label={label(i) + ' · ' + format(v)}
                tabIndex={i === tab ? 0 : -1}
                className={hot === i ? 'hot' : ''}
                style={
                  { '--y': y + '%', '--dot': v < 0 ? '#fcaa8f' : 'var(--hi)' } as CSSProperties
                }
                onPointerEnter={() => setHot(i)}
                onFocus={() => {
                  setHot(i);
                  setTab(i);
                }}
                onBlur={() => setHot(null)}
                onKeyDown={(event) => {
                  const target = (
                    {
                      ArrowLeft: i - 1,
                      ArrowRight: i + 1,
                      Home: 0,
                      End: points.length - 1,
                    } as Record<string, number>
                  )[event.key];
                  if (target !== undefined) {
                    event.preventDefault();
                    const button = event.currentTarget.parentElement?.children[target];
                    if (button instanceof HTMLButtonElement) button.focus();
                  }
                }}
                onClick={() => open(i + 1, metric)}
              >
                {!line && (
                  <i
                    className={v === 0 ? 'zero' : v < 0 ? 'neg' : ''}
                    style={{ height: Math.abs(100 - zero - y) + '%' }}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
      <div className="axis">
        {[1, 5, 10, 15, 20, 25, days.length].map((day) => (
          <span key={day} style={{ left: (100 * (day - 0.5)) / days.length + '%' }}>
            {day}
          </span>
        ))}
      </div>
      <select
        className="day-picker"
        aria-label="Ver detalle por día"
        value=""
        onChange={(event) => open(Number(event.target.value), metric)}
      >
        <option value="" disabled>
          Ver detalle por día
        </option>
        {values.map((amount, i) => (
          <option value={i + 1} key={i}>
            {label(i)} · {format(amount)}
          </option>
        ))}
      </select>
    </>
  );
}
