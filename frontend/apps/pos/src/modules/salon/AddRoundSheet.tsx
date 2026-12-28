import { useMemo, useState } from 'react';
import { formatARS, uuid, type Product } from '@pizzalog/shared';
import { useCatalog, type CartLine } from '@/modules/sale/hooks';
import { OrderComposer } from '@/modules/order/OrderComposer';
import { LineEditorModal } from '@/modules/order/LineEditorModal';
import { partitionCatalog } from '@/modules/order/catalogUtils';
import { usePosConfig } from '@/lib/posConfig';
import { useAddRound } from './hooks';
import { dispatchComandas, getPrinterSettings } from '@/print/printer';

export function AddRoundSheet({
  sessionId,
  placeLabel,
  accountLabel,
  onClose,
}: {
  sessionId: number;
  placeLabel?: string;
  accountLabel?: string;
  onClose: () => void;
}) {
  const catalog = useCatalog();
  const addRound = useAddRound();
  const { config: posConfig } = usePosConfig();

  const allProducts = catalog.data?.products ?? [];
  const allCategories = catalog.data?.categories ?? [];

  const { categories, extraProducts } = useMemo(
    () => partitionCatalog(allProducts, allCategories, true),
    [allProducts, allCategories],
  );

  const [lines, setLines] = useState<CartLine[]>([]);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function addLine(line: CartLine) {
    setLines((prev) => {
      const f = prev.find((l) => l.key === line.key);
      if (f) return prev.map((l) => (l.key === line.key ? { ...l, quantity: l.quantity + 1 } : l));
      return [...prev, line];
    });
  }

  function attachExtraToLine(lineKey: string, extra: Product) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== lineKey) return l;
        return {
          ...l,
          key: `${l.key}-ex${extra.id}-${uuid().slice(0, 4)}`,
          unitPrice: (Number(l.unitPrice) || 0) + (Number(extra.price) || 0),
          label: `${l.label} (+ ${extra.name})`,
        };
      }),
    );
  }

  function setLineNote(key: string, note: string) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, note: note || undefined } : l)));
  }

  function inc(key: string) {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l)));
  }

  function dec(key: string) {
    setLines((prev) =>
      prev.map((l) => (l.key === key ? { ...l, quantity: l.quantity - 1 } : l)).filter((l) => l.quantity > 0),
    );
  }

  function removeLine(key: string) {
    setLines((prev) => prev.filter((l) => l.key !== key));
  }

  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const subtotal = lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
  const editingLine = lines.find((l) => l.key === editingKey) ?? null;

  async function send() {
    setError(null);
    const snapshot = [...lines];
    try {
      await addRound.mutateAsync({
        sessionId,
        items: snapshot.map((l) => ({
          product_id: l.product.id,
          qty: l.quantity,
          name: l.label,
          unit_price: l.unitPrice,
          ...(l.variant ? { variant_id: l.variant.id } : {}),
          ...(l.note ? { note: l.note } : {}),
        })),
      });
      const settings = await getPrinterSettings();
      if (settings.autoComanda) {
        void dispatchComandas({
          place: placeLabel || 'Salón',
          account: accountLabel,
          lines: snapshot.map((l) => ({
            qty: l.quantity,
            label: l.label,
            note: l.note,
            categoryId: l.product.category_id,
            categoryName: categories.find((c) => c.id === l.product.category_id)?.name,
          })),
        });
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo enviar la comanda');
    }
  }

  return (
    <div className="overlay" onClick={() => !addRound.isPending && onClose()}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">Nueva comanda</h2>

        <OrderComposer
          allProducts={allProducts}
          allCategories={allCategories}
          lines={lines}
          salonOnly
          compact
          onAddLine={addLine}
          onAttachExtra={attachExtraToLine}
        />

        {lines.length > 0 && (
          <div className="round-selected">
            {lines.map((l) => (
              <div key={l.key} className="round-line">
                <button
                  type="button"
                  onClick={() => setEditingKey(l.key)}
                  style={{
                    flex: 1,
                    textAlign: 'left',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: 'pointer',
                    color: 'var(--text)',
                  }}
                >
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    {l.label}{' '}
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>✎ nota/extra</span>
                  </div>
                  {l.note && (
                    <div style={{ fontSize: 12, color: 'var(--ocre)', fontStyle: 'italic' }}>
                      📝 {l.note}
                    </div>
                  )}
                </button>
                <div className="qty">
                  <button type="button" className="qty__btn" onClick={() => dec(l.key)} aria-label="Quitar uno">
                    −
                  </button>
                  <span className="qty__n">{l.quantity}</span>
                  <button type="button" className="qty__btn" onClick={() => inc(l.key)} aria-label="Agregar uno">
                    +
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {error && <p className="t-error">{error}</p>}

        <div className="sheet-actions">
          <button type="button" className="sheet__cancel" onClick={onClose} disabled={addRound.isPending}>
            Cancelar
          </button>
          <button
            type="button"
            className="t-btn t-btn--primary"
            disabled={count === 0 || addRound.isPending}
            onClick={() => void send()}
          >
            {addRound.isPending
              ? 'Enviando…'
              : `Enviar a cocina (${count}) · ${formatARS(subtotal)}`}
          </button>
        </div>
      </div>

      {editingLine && (
        <LineEditorModal
          line={editingLine}
          quickNotes={posConfig.quick_notes}
          extraProducts={extraProducts}
          allowDiscount={false}
          onSaveNote={setLineNote}
          onAttachExtra={attachExtraToLine}
          onInc={inc}
          onDec={dec}
          onRemove={removeLine}
          onClose={() => setEditingKey(null)}
        />
      )}
    </div>
  );
}
