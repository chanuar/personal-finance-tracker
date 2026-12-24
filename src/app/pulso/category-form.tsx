import { useState } from 'react';
import type { CategoryEdit, Report } from '../../server/dashboard';
import type { Row } from './daily';
import { palette } from './report';

export function CategoryForm({
  report,
  entries,
  row,
  saving,
  persist,
}: {
  report: Report;
  entries: string[];
  row?: Row;
  saving: boolean;
  persist: (edit: CategoryEdit) => void;
}) {
  const [choice, choose] = useState(
    row?.categoryOrigin ? (row.category === 'Sin categoría' ? 'clear' : 'use:' + row.category) : '',
  );
  const [name, rename] = useState('');
  const create = choice === 'create';
  const assign = create || choice.startsWith('use:');
  const duplicate =
    create &&
    ['Sin categoría', ...report.options.map((c) => c.name)].some(
      (c) => c.localeCompare(name.trim(), 'es', { sensitivity: 'base' }) === 0,
    );
  const count = row?.sameMerchant;
  return (
    <form
      className="category-form"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void persist({
          action: 'classify',
          month: report.month,
          entries,
          category: create ? name.trim() : assign ? choice.slice(4) : null,
          color: create ? String(form.get('color')) : undefined,
          automatic: choice === 'auto' || undefined,
          remember: form.has('remember'),
          history: form.has('history') ? row?.historyRef : undefined,
        });
      }}
    >
      <select
        aria-label="Asignar categoría"
        value={choice}
        onChange={(event) => choose(event.target.value)}
        required
      >
        <option value="" disabled>
          Elige una categoría
        </option>
        <option value="create">+ Crear categoría</option>
        {report.options.map((c) => (
          <option key={c.name} value={'use:' + c.name}>
            {c.name}
          </option>
        ))}
        <option value="clear">Sin categoría</option>
        <option value="auto">Restaurar clasificación automática</option>
      </select>
      {create && (
        <>
          <label>
            Nombre
            <input
              required
              maxLength={80}
              value={name}
              onChange={(e) => rename(e.target.value)}
              placeholder="Ej. Deporte"
            />
          </label>
          {duplicate && <small role="alert">Ya existe esa categoría. Elígela en la lista.</small>}
          <div className="swatches" role="radiogroup" aria-label="Color de la categoría">
            {palette.map((color, i) => (
              <input
                key={color}
                type="radio"
                name="color"
                value={color}
                aria-label={['Lima', 'Lavanda', 'Coral', 'Menta', 'Rosa', 'Amarillo'][i]}
                style={{ background: color }}
                defaultChecked={i === 0}
              />
            ))}
          </div>
        </>
      )}
      {assign && count != null && (
        <>
          <label className="check">
            <input type="checkbox" name="remember" />
            Recordar esta categoría para futuras compras
          </label>
          {count > 0 && (
            <label className="check">
              <input type="checkbox" name="history" />
              {count === 1
                ? 'Aplicar también a 1 compra de este comercio en el historial'
                : 'Aplicar también a ' + count + ' compras de este comercio en el historial'}
            </label>
          )}
        </>
      )}
      <button
        className="confirm"
        disabled={saving || !choice || (create && (!name.trim() || duplicate))}
      >
        {row ? 'Guardar categoría' : 'Aplicar a ' + entries.length}
      </button>
    </form>
  );
}
