import { useLayoutEffect, useRef, type ReactNode } from 'react';
import type { Metric } from './daily';
import { icon } from './icons';
import type { View } from './report';
import type { Row } from './daily';

export type Detail = { entry: number } | { day: number; metric: Metric } | 'flow' | 'savings';

export function Sheet({
  active,
  children,
  close,
  back,
  tag,
  arrows,
}: {
  active: Detail;
  children: ReactNode;
  close: () => void;
  back?: () => void;
  tag: string;
  arrows: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.scrollTop = 0;
    if (!dialog.contains(document.activeElement)) dialog.focus();
  }, [active]);
  return (
    <dialog
      ref={ref}
      aria-labelledby="detail-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const rect = e.currentTarget.getBoundingClientRect();
        if (e.clientX < rect.left || e.clientY < rect.top) close();
      }}
    >
      <div className="panel-head">
        <div className="inline">
          {back && (
            <button className="icon back" aria-label="Volver" onClick={back}>
              {icon('prev')}
            </button>
          )}
          <span className="tag">{tag}</span>
        </div>
        <div className="inline">
          {arrows}
          <button aria-label="Cerrar" className="icon" onClick={close}>
            {icon('close')}
          </button>
        </div>
      </div>
      {children}
    </dialog>
  );
}

export function detail(
  v: View,
  key: Detail,
  switchDay: (day: number, metric: Metric) => void,
  go: () => void,
  editor: (v: View, row: Row) => ReactNode,
) {
  const { rows, totals: t, days, format, money, list } = v;
  const title = (label: string, value: number) => (
    <>
      <h2 id="detail-title" aria-live="polite">
        {label}
      </h2>
      <strong className="money big">{format(value)}</strong>
    </>
  );
  const item = (label: string, value: number) => (
    <div className="item">
      <span>{label}</span>
      {money(value, true)}
    </div>
  );
  const fact = (label: string, value: ReactNode) => (
    <div className="fact">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );
  const total = (label: string, value: number) => (
    <div className="total-line">
      {label}
      {money(value)}
    </div>
  );
  const topic = (label: string) => <h3 className="panel-topic">{label}</h3>;
  const fullDate = (iso: string) =>
    new Date(iso + 'T12:00:00').toLocaleDateString('es-ES', { dateStyle: 'long' });
  if (typeof key === 'string') {
    const flow = key === 'flow';
    const investment = t.investmentInMinor - t.investmentOutMinor;
    const adjustment = t.reimbursementsReceivedMinor - t.reimbursedMinor;
    return {
      tag: v.period,
      body: (
        <>
          {flow ? (
            <>
              {title('Flujo neto', t.cashFlowMinor)}
              {item('Entradas', t.cashInMinor)}
              {item('Salidas', -t.cashOutMinor)}
              <p className="hint">
                Incluye inversiones y Bizum en la fecha del movimiento. Los traspasos propios quedan
                fuera.
              </p>
            </>
          ) : (
            <>
              {title('Ahorro', t.savingsMinor)}
              {item('Ingresos', t.incomeMinor)}
              {item('Gastos', -t.expensesMinor)}
              <p className="hint">
                El dinero que inviertes sale de tus cuentas y sigue formando parte de tu ahorro.
              </p>
            </>
          )}
          {topic('Del ahorro al flujo de caja')}
          {item('Ahorro', t.savingsMinor)}
          {item('Inversiones', investment)}
          {adjustment !== 0 && item('Reembolsos entre meses', adjustment)}
          {total('Flujo neto', t.cashFlowMinor)}
          <button className="textlink" onClick={go}>
            {flow ? 'Ver cuentas' : 'Ver gastos'}
            {icon('arrow')}
          </button>
        </>
      ),
    };
  }
  if ('day' in key) {
    const { day, metric } = key;
    const group = days[day - 1]!;
    return {
      tag: { variable: 'Gasto sin vivienda', spend: 'Gasto total', flow: 'Flujo neto' }[metric],
      arrows: (
        <>
          <button
            className="icon"
            aria-label="Día anterior"
            disabled={day === 1}
            onClick={() => switchDay(day - 1, metric)}
          >
            {icon('prev')}
          </button>
          <button
            className="icon"
            aria-label="Día siguiente"
            disabled={day === days.length}
            onClick={() => switchDay(day + 1, metric)}
          >
            {icon('next')}
          </button>
        </>
      ),
      body: (
        <>
          {title(day + ' de ' + v.monthName, group[metric])}
          <div className="facts">
            {fact('Gastos sin vivienda', money(group.variable))}
            {fact('Gasto total', money(group.spend))}
            {fact('Flujo neto', money(group.flow, true))}
          </div>
          {topic('Movimientos')}
          {list(rows.filter((r) => Number(r.date.slice(-2)) === day))}
        </>
      ),
    };
  }
  const r = rows[key.entry]!;
  return {
    tag: 'Movimiento',
    body: (
      <>
        {title(r.name, r.amount)}
        {r.note && <p className="personal-note">{r.note}</p>}
        <div className="facts">
          {fact('Cuenta', r.bank)}
          {fact('Fecha', fullDate(r.date))}
          {fact(
            'Categoría',
            <>
              {r.category}
              {r.categoryOrigin && (
                <small className="category-origin">
                  {r.categoryOrigin === 'manual' ? 'Manual' : 'Automática'}
                  {r.recurring && ' · Pago mensual'}
                </small>
              )}
            </>,
          )}
          {r.bizum && fact('Método', 'Bizum')}
          {r.person && fact(r.amount < 0 ? 'Destinatario' : 'Remitente', r.person)}
        </div>
        {r.links.length > 0 &&
          topic(
            r.kind === 'transfer'
              ? 'Contrapartida'
              : r.amount < 0
                ? 'Reembolsos'
                : 'Compras vinculadas',
          )}
        {r.links.map((link, i) => {
          const content = (
            <>
              <span>
                {link.purchase?.name ?? link.person ?? link.bank}
                <small>
                  {(link.purchase || link.person) && link.bank + ' · '}
                  {fullDate(link.date)}
                </small>
                {link.note && <small className="personal-note">{link.note}</small>}
              </span>
              {money(link.amount, true)}
            </>
          );
          return link.index === null ? (
            <div className="mini" key={i}>
              {content}
            </div>
          ) : (
            <button className="mini" key={i} onClick={() => v.open(link.index!)}>
              {content}
              {icon('next')}
            </button>
          );
        })}
        {r.kind === 'transfer' ? (
          <p className="hint">
            {r.ownTransfer
              ? r.ownTransfer.otherDate
                ? `Coincidencia automática con ${r.ownTransfer.bank} del ${fullDate(r.ownTransfer.otherDate)}. `
                : `El extracto identifica tu cuenta de ${r.ownTransfer.bank}. Falta el movimiento de esa cuenta. `
              : r.manualTransfer && !r.links.length
                ? 'Marcado como propio sin vincular la otra parte. '
                : null}
            Este traspaso entre cuentas propias queda fuera del gasto, los ingresos y el flujo neto.
          </p>
        ) : r.kind === 'investment' ? (
          <p className="hint">La inversión solo afecta al flujo de caja.</p>
        ) : r.kind === 'income' || r.kind === 'interest' ? (
          total('Ingreso', r.income)
        ) : (
          total(r.allocated ? 'Tu parte' : 'Gasto', r.spend)
        )}
        {editor(v, r)}
      </>
    ),
  };
}
