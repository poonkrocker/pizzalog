import { useState } from 'react';
import { formatARS, type Product } from '@pizzalog/shared';
import type { CartLine } from '@/modules/sale/hooks';

interface Props {
  line: CartLine;
  quickNotes: string[];
  extraProducts?: Product[];
  allowDiscount?: boolean;
  onSaveNote: (key: string, note: string) => void;
  onAttachExtra?: (key: string, extra: Product) => void;
  onSetDiscount?: (key: string, pct: number, fixedAmount?: number) => void;
  onInc: (key: string) => void;
  onDec: (key: string) => void;
  onRemove: (key: string) => void;
  onClose: () => void;
}

export function LineEditorModal({
  line,
  quickNotes,
  extraProducts = [],
  allowDiscount = true,
  onSaveNote,
  onAttachExtra,
  onSetDiscount,
  onInc,
  onDec,
  onRemove,
  onClose,
}: Props) {
  const [note, setNote] = useState(line.note ?? '');
  const [customDisc, setCustomDisc] = useState('');

  function toggleChip(chip: string) {
    const parts = note
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const exists = parts.some((p) => p.toLowerCase() === chip.toLowerCase());
    const next = exists
      ? parts.filter((p) => p.toLowerCase() !== chip.toLowerCase())
      : [...parts, chip];
    setNote(next.join(', '));
  }

  function handleSaveAndClose() {
    onSaveNote(line.key, note.trim());
    onClose();
  }

  const orig = line.originalPrice ?? line.unitPrice;

  return (
    <div className="overlay" style={{ zIndex: 85 }} onClick={handleSaveAndClose}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title" style={{ marginBottom: 4 }}>
          {line.label}
        </h2>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 14,
            paddingBottom: 10,
            borderBottom: '1px solid var(--line)',
          }}
        >
          <span style={{ fontSize: 14, color: 'var(--price, var(--ocre))', fontWeight: 700 }}>
            {formatARS(line.unitPrice)} c/u · Total {formatARS(line.unitPrice * line.quantity)}
          </span>
          <div className="qty">
            <button type="button" className="qty__btn" onClick={() => onDec(line.key)} aria-label="Quitar uno">
              −
            </button>
            <span className="qty__n">{line.quantity}</span>
            <button type="button" className="qty__btn" onClick={() => onInc(line.key)} aria-label="Agregar uno">
              +
            </button>
          </div>
        </div>

        {/* Nota de cocina con chips rápidos */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
            📝 Nota para cocina / barra
          </div>
          {quickNotes.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
              {quickNotes.map((chip) => {
                const active = note
                  .split(',')
                  .map((s) => s.trim().toLowerCase())
                  .includes(chip.toLowerCase());
                return (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => toggleChip(chip)}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 999,
                      border: active ? '1px solid var(--red)' : '1px solid var(--line)',
                      background: active ? 'var(--red)' : 'var(--surface-2)',
                      color: active ? '#fff' : 'var(--text)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    {active ? '✓ ' : '+ '}
                    {chip}
                  </button>
                );
              })}
            </div>
          )}
          <input
            type="text"
            className="t-input"
            placeholder="Escribí una indicación libre (ej: sin aceitunas, bien cocida…)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>

        {/* Extras rápidos */}
        {onAttachExtra && extraProducts.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
              🧀 Sumar extra a este ítem
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {extraProducts.map((ex) => (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => {
                    onSaveNote(line.key, note.trim());
                    onAttachExtra(line.key, ex);
                    onClose();
                  }}
                  style={{
                    padding: '6px 10px',
                    borderRadius: 10,
                    border: '1px solid var(--line)',
                    background: 'var(--surface-2)',
                    color: 'var(--text)',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  + {ex.name} ({formatARS(ex.price)})
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Descuento por ítem */}
        {allowDiscount && onSetDiscount && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
              🏷️ Descuento en este producto
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 6, marginBottom: 8 }}>
              {[0, 10, 15, 20, 30, 50].map((pct) => {
                const active = (line.discountPct ?? 0) === pct;
                return (
                  <button
                    key={pct}
                    type="button"
                    className="t-btn"
                    style={{
                      minHeight: 34,
                      padding: '4px 6px',
                      fontSize: 12,
                      fontWeight: 700,
                      background: active ? 'rgba(253, 183, 64, 0.22)' : 'var(--surface-2)',
                      border: active ? '1px solid var(--ocre)' : '1px solid var(--line)',
                      color: 'var(--ocre)',
                    }}
                    onClick={() => onSetDiscount(line.key, pct)}
                  >
                    {pct === 0 ? '0%' : `${pct}%`}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="number"
                min="0"
                max={orig}
                className="t-input"
                placeholder="Monto fijo $ por unidad"
                value={customDisc}
                onChange={(e) => setCustomDisc(e.target.value)}
              />
              <button
                type="button"
                className="t-btn"
                disabled={!customDisc || parseFloat(customDisc) <= 0}
                onClick={() => {
                  const val = parseFloat(customDisc);
                  if (!isNaN(val) && val > 0) {
                    onSetDiscount(line.key, 0, val);
                    setCustomDisc('');
                  }
                }}
                style={{ whiteSpace: 'nowrap' }}
              >
                Aplicar $
              </button>
            </div>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: 8, marginTop: 8 }}>
          <button
            type="button"
            className="t-btn method-btn--danger"
            onClick={() => {
              onRemove(line.key);
              onClose();
            }}
          >
            🗑 Quitar
          </button>
          <button
            type="button"
            className="t-btn t-btn--primary"
            onClick={handleSaveAndClose}
          >
            Guardar cambios
          </button>
        </div>
      </div>
    </div>
  );
}
