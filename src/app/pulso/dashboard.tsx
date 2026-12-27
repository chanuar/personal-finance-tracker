'use client';

import { useEffect, useReducer, useRef, useState } from 'react';
import Link from 'next/link';
import type { Report } from '../../server/dashboard';
import AutoSync from '../auto-sync';
import Chart from './chart';
import Evolution from './evolution';
import Subscriptions from './subscriptions';
import { StatementImport } from './statement-import';
import { detail, Sheet, type Detail } from './detail';
import { readReport, useLinkEditor } from './link-editor';
import { brand, icon } from './icons';
import { bankColor, view } from './report';
import { Accounts } from './accounts';
import { bizum, breakdown, movements, type Filters } from './views';
import './pulso.css';

const tabs = [
  ['Resumen', 'home'],
  ['Evolución', 'line'],
  ['Movimientos', 'list'],
  ['Cuentas', 'bank'],
  ['Bizum', 'swap'],
  ['Suscripciones', 'repeat'],
] as const;
type Page = (typeof tabs)[number][0] | 'Comparar' | 'Detalle';
const route = (page: Page) => (page === 'Evolución' ? 'evolucion' : page.toLowerCase());
const settings = (
  <Link
    href="/?settings=1"
    prefetch={false}
    className="settings"
    aria-label="Configuración y conexiones"
  >
    {icon('bank')}
    <span>Configuración</span>
  </Link>
);

export default function Dashboard({ sync }: { sync: boolean }) {
  const [report, setReport] = useState<Report | null>();
  const [failed, setFailed] = useState(false);
  const [period, select] = useState<{ month?: string; currency?: string; snapshotOnly?: boolean }>(
    {},
  );
  const [changes, refresh] = useReducer((n: number) => n + 1, 0);
  const [page, setPage] = useState<Page>('Resumen');
  const inAccounts = page === 'Cuentas' || page === 'Detalle';
  const [bank, setBank] = useState('');
  const [filters, setFilters] = useState<Filters>({});
  const [trail, setTrail] = useState<Detail[]>([]);
  const [downloads, synced] = useReducer((n: number) => n + 1, 0);
  const [applied, setApplied] = useState(0);
  if (!trail.length && !filters.selected && applied !== downloads) setApplied(downloads);
  const version = changes + applied;
  const [hidden, hide] = useState(() => {
    if (typeof window === 'undefined') return false;
    try {
      return sessionStorage.getItem('pulso:private') === '1';
    } catch {
      return true;
    }
  });
  const [privacyUnsaved, setPrivacyUnsaved] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLElement>(null);
  const previousPage = useRef(page);
  const { editor, notice, batch, review } = useLinkEditor(refresh, hidden, trail.at(-1));

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const data = await readReport(
          {
            currency: period.currency,
            month: !inAccounts && period.snapshotOnly ? undefined : period.month,
            balances: inAccounts || undefined,
          },
          controller.signal,
        );
        if (!controller.signal.aborted) {
          if (!data && !inAccounts && period.currency) {
            select({});
            return;
          }
          setReport(data);
          setFilters((current) => ({
            ...current,
            selected: undefined,
            category: data?.rows.some((r) => r.category === current.category)
              ? current.category
              : undefined,
          }));
          setTrail([]);
          setFailed(false);
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [period, version, inAccounts]);

  useEffect(() => {
    function restore() {
      const tab =
        location.hash === '#detalle'
          ? 'Detalle'
          : location.hash === '#comparar'
            ? 'Comparar'
            : (tabs.find(([name]) => route(name) === location.hash.slice(1))?.[0] ?? 'Resumen');
      setPage(tab);
      setTrail([]);
      setFilters({});
    }
    restore();
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  useEffect(() => {
    if (previousPage.current === page) return;
    previousPage.current = page;
    focusContent();
  }, [page]);

  function focusContent() {
    stage.current?.scrollTo(0, 0);
    content.current?.focus({ preventScroll: true });
  }

  function go(tab: Page, next: Filters = {}) {
    if (page !== tab) history.pushState(null, '', '#' + route(tab));
    else focusContent();
    setPage(tab);
    setTrail([]);
    setFilters(next);
  }
  const browse = (next?: Filters) => go('Movimientos', next);
  function show(next: Detail) {
    const previous = trail.findIndex(
      (p) =>
        typeof p === 'object' &&
        'entry' in p &&
        typeof next === 'object' &&
        'entry' in next &&
        p.entry === next.entry,
    );
    setTrail(previous < 0 ? [...trail, next] : trail.slice(0, previous + 1));
  }
  const status = (
    <>
      {report !== undefined && <AutoSync enabled={sync} onSync={synced} />}
      {privacyUnsaved && (
        <p role="alert">No se pudo guardar la preferencia de privacidad para esta pestaña.</p>
      )}
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {failed && (
        <p role="alert">
          No se ha podido actualizar el panel.{' '}
          <button className="textlink" onClick={refresh}>
            Reintentar
          </button>
        </p>
      )}
    </>
  );
  const skip = (
    <a
      className="skip"
      href="#main-content"
      onClick={(event) => {
        event.preventDefault();
        focusContent();
      }}
    >
      Saltar al contenido
    </a>
  );
  if (!report)
    return (
      <div className="pulso">
        {skip}
        <main className="welcome" id="main-content" ref={content} tabIndex={-1}>
          <h1 className="sr-only">Finanzas personales</h1>
          {brand}
          {status}
          {!failed && (
            <p role="status">
              {report === null
                ? inAccounts
                  ? 'Aún no hay saldos registrados.'
                  : 'No hay movimientos. Conecta un banco o importa un extracto PDF de Trade Republic.'
                : 'Cargando movimientos…'}
            </p>
          )}
          {report === null && (
            <>
              {!inAccounts && (
                <button className="textlink" onClick={() => go('Cuentas')}>
                  Ver cuentas
                </button>
              )}
              <StatementImport onImport={refresh} />
            </>
          )}
          {settings}
        </main>
      </div>
    );

  const v = view(report, hidden, (index) => show({ entry: index }));
  const { months, month, period: label, currencies, currency, totals: t, format } = v;
  const index = months.indexOf(month);
  const active = trail.at(-1);
  const panel =
    active &&
    detail(
      v,
      active,
      (day, metric) => setTrail([{ day, metric }]),
      () => (active === 'flow' ? go('Cuentas') : browse({ kind: 'spend' })),
      editor,
    );
  const privacy = hidden ? 'Mostrar importes' : 'Ocultar importes';
  const section = page === 'Comparar' ? 'Evolución' : inAccounts ? 'Cuentas' : page;
  const metrics = [
    ['Gastos', t.expensesMinor, 'up', () => browse({ kind: 'spend' })],
    ['Ingresos', t.incomeMinor, 'in', () => browse({ kind: 'income' })],
    ['Ahorro', t.savingsMinor, 'line', () => show('savings')],
    ['Flujo neto', t.cashFlowMinor, 'swap', () => show('flow')],
  ] as const;
  function change(next: { month?: string; currency: string }) {
    setFilters({});
    select({
      ...next,
      snapshotOnly: !!(next.month && v.bookedMonths && !v.bookedMonths.includes(next.month)),
    });
  }
  function inspect(name: string, target?: string) {
    setBank(name);
    if (target && target !== month) change({ currency, month: target });
    if (page !== 'Detalle') go('Detalle');
  }
  return (
    <div className={'pulso' + (hidden ? ' hide' : '')}>
      {skip}
      <div className="stage" ref={stage}>
        <div className="wrap">
          <header>
            {brand}
            <nav>
              {tabs.map(([name, symbol]) => (
                <button
                  key={name}
                  onClick={() => go(name)}
                  className={section === name ? 'current' : ''}
                  aria-current={section === name ? 'page' : undefined}
                >
                  {icon(symbol)}
                  {name}
                </button>
              ))}
            </nav>
            <div className="banklist">
              <span className="tag">Por banco</span>
              {(inAccounts && v.holdings ? v.holdings.map((h) => h.bank) : v.banks).map((bank) => (
                <button
                  key={bank}
                  className={page === 'Movimientos' && filters.bank === bank ? 'current' : ''}
                  onClick={() => (inAccounts ? inspect(bank) : browse({ bank }))}
                >
                  <i style={bankColor(bank)} />
                  {bank}
                </button>
              ))}
            </div>
            <div className="tools">
              {currencies.length > 1 && (
                <select
                  value={currency}
                  aria-label="Divisa"
                  onChange={(e) => change({ currency: e.target.value })}
                >
                  {currencies.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              )}
              <button
                className="icon"
                aria-label={privacy}
                title={
                  hidden
                    ? 'Mostrar nombres, descripciones e importes'
                    : 'Ocultar nombres, descripciones e importes'
                }
                onClick={() => {
                  if (!hidden) setFilters({ ...filters, query: '', selected: undefined });
                  hide(!hidden);
                  try {
                    sessionStorage.setItem('pulso:private', hidden ? '0' : '1');
                    setPrivacyUnsaved(false);
                  } catch {
                    setPrivacyUnsaved(true);
                  }
                }}
              >
                {icon(hidden ? 'off' : 'eye', 19)}
                <span>{privacy}</span>
              </button>
              {settings}
            </div>
          </header>
          <main
            className="workspace"
            id="main-content"
            ref={content}
            tabIndex={-1}
            aria-labelledby="page-title"
          >
            {status}
            <div
              className={
                'between' +
                (inAccounts
                  ? ' accountTop'
                  : page === 'Resumen' || section === 'Evolución'
                    ? ''
                    : ' view-head')
              }
            >
              <h1 id="page-title">{section}</h1>
              {inAccounts && (
                <div className="options" role="group" aria-label="Vista de cuentas">
                  <button aria-pressed={page === 'Cuentas'} onClick={() => go('Cuentas')}>
                    Reparto
                  </button>
                  <button aria-pressed={page === 'Detalle'} onClick={() => go('Detalle')}>
                    Detalle
                  </button>
                </div>
              )}
              {section === 'Evolución' ? (
                <div className="options" role="group" aria-label="Vista de evolución">
                  <button aria-pressed={page === 'Evolución'} onClick={() => go('Evolución')}>
                    Tendencia
                  </button>
                  <button aria-pressed={page === 'Comparar'} onClick={() => go('Comparar')}>
                    Comparar
                  </button>
                </div>
              ) : (
                page !== 'Suscripciones' && (
                  <div className="month">
                    <button
                      className="icon"
                      disabled={index >= months.length - 1}
                      aria-label="Mes anterior"
                      onClick={() => change({ currency, month: months[index + 1] })}
                    >
                      {icon('prev', 16)}
                    </button>
                    <span aria-live="polite">{label}</span>
                    <button
                      className="icon"
                      disabled={index === 0}
                      aria-label="Mes siguiente"
                      onClick={() => change({ currency, month: months[index - 1] })}
                    >
                      {icon('next', 16)}
                    </button>
                  </div>
                )
              )}
            </div>
            {inAccounts !== !!v.holdings ? (
              failed ? null : (
                <p role="status">Cargando datos…</p>
              )
            ) : section === 'Evolución' ? (
              <Evolution
                key={currency}
                view={v}
                version={version}
                hidden={hidden}
                compare={page === 'Comparar'}
                onCompare={() => go('Comparar')}
                open={(month) => {
                  change({ month, currency });
                  go('Resumen');
                }}
              />
            ) : page === 'Suscripciones' ? (
              <Subscriptions key={currency} view={v} hidden={hidden} version={version} />
            ) : page === 'Resumen' ? (
              <>
                <div className="overview">
                  {metrics.map(([name, value, symbol, action]) => (
                    <button key={name} onClick={action}>
                      <span>
                        {icon(symbol)}
                        {name}
                      </span>
                      <b className="money">{format(value)}</b>
                    </button>
                  ))}
                </div>
                <Chart
                  key={month + currency}
                  days={v.days}
                  month={v.monthName}
                  format={format}
                  unit={v.unit}
                  open={(day, metric) => show({ day, metric })}
                />
                {breakdown(v, browse)}
              </>
            ) : page === 'Movimientos' ? (
              movements(v, filters, setFilters, batch, refresh)
            ) : inAccounts ? (
              <Accounts
                key={currency}
                v={v}
                hidden={hidden}
                detail={page === 'Detalle'}
                review={review}
                selected={bank}
                inspect={inspect}
                browse={(name) => browse({ bank: name })}
              />
            ) : (
              bizum(v, filters.query, (query) => setFilters({ query }))
            )}
          </main>
        </div>
      </div>
      {panel && active && (
        <Sheet
          active={active}
          tag={panel.tag}
          arrows={panel.arrows}
          close={() => setTrail([])}
          back={trail.length > 1 ? () => setTrail(trail.slice(0, -1)) : undefined}
        >
          {panel.body}
        </Sheet>
      )}
    </div>
  );
}
