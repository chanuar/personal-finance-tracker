import { Fragment } from 'react';
import { icon } from './icons';
import { scale } from './daily';
import type { View } from './report';

const long = new Intl.DateTimeFormat('es-ES', { month: 'long' });
export function name(month: string) {
  const label = long.format(new Date(month + '-01T12:00:00'));
  return label[0]!.toUpperCase() + label.slice(1);
}
export const period = (month: string) => name(month) + ' de ' + month.slice(0, 4);

export function Plot({
  months,
  line,
  selected,
  choose,
  view,
}: {
  months: { month: string; value: number | undefined }[];
  line: boolean;
  selected: string;
  choose: (month: string) => void;
  view: Pick<View, 'format' | 'unit'>;
}) {
  const values = months.map(({ value }) => value ?? 0);
  const { ticks, zero, points } = scale(values);
  const base = 100 - zero;
  const compact = new Intl.NumberFormat('es-ES', { notation: 'compact', maximumFractionDigits: 2 });
  const paths: { start: number; path: string }[] = [];
  for (const [i, { x, y }] of points.entries()) {
    if (months[i]!.value === undefined) continue;
    if (months[i - 1]?.value === undefined) paths.push({ start: x, path: 'M' + x + ' ' + y });
    else paths.at(-1)!.path += ' L' + x + ' ' + y;
  }
  return (
    <div className="chartWindow">
      <div
        className="axes"
        role="group"
        aria-label="Seleccionar mes"
        style={{ minWidth: months.length * 25 }}
      >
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
                <stop stopColor="var(--hi)" stopOpacity=".19" />
                <stop offset="1" stopColor="var(--hi)" stopOpacity=".005" />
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
        {months.map(({ month, value }, i) => {
          const { x, y } = points[i]!;
          const label = name(month);
          const text = value !== undefined ? view.format(value) : 'Sin datos';
          return (
            <Fragment key={month}>
              <button
                className="slot"
                disabled={value === undefined}
                aria-label={period(month) + ' · ' + text}
                aria-pressed={month === selected}
                onClick={() => choose(month)}
                style={{ left: (100 * i) / months.length + '%', width: 100 / months.length + '%' }}
              >
                {value !== undefined && (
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
                <span className={months.length > 7 ? 'monthLabel compact' : 'monthLabel'}>
                  {label}
                </span>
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
    </div>
  );
}

export function ChartControls({
  duration,
  line,
  setLine,
  resize,
}: {
  duration: number;
  line: boolean;
  setLine: (b: boolean) => void;
  resize: (n: number) => void;
}) {
  return (
    <div className="inline periods">
      {[3, 6, 12].map((n) => (
        <button key={n} aria-pressed={duration === n} onClick={() => resize(n)}>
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
  );
}
