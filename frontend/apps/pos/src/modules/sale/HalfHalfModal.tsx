import { useMemo, useState } from 'react';
import { formatARS, type Category, type Product } from '@pizzalog/shared';
import { filterCombinablePizzas } from '@/modules/order/catalogUtils';

export { filterCombinablePizzas };

interface Props {
  products: Product[];
  categories?: Category[];
  onAdd: (line: { product: Product; secondProduct: Product; unitPrice: number; label: string }) => void;
  onClose: () => void;
}

export function HalfHalfModal({ products, categories = [], onAdd, onClose }: Props) {
  const combinable = useMemo(
    () => filterCombinablePizzas(products, categories),
    [products, categories],
  );

  const [query, setQuery] = useState('');
  const [p1Id, setP1Id] = useState<number | null>(combinable[0]?.id ?? null);
  const [p2Id, setP2Id] = useState<number | null>(combinable[1]?.id ?? combinable[0]?.id ?? null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return combinable;
    return combinable.filter((p) => p.name.toLowerCase().includes(q));
  }, [combinable, query]);

  const p1 = combinable.find((p) => p.id === p1Id);
  const p2 = combinable.find((p) => p.id === p2Id);

  const finalPrice = p1 && p2 ? Math.max(Number(p1.price) || 0, Number(p2.price) || 0) : 0;

  const handleConfirm = () => {
    if (!p1 || !p2) return;
    onAdd({
      product: p1,
      secondProduct: p2,
      unitPrice: finalPrice,
      label: `1/2 ${p1.name} + 1/2 ${p2.name}`,
    });
    onClose();
  };

  return (
    <div className="overlay" style={{ zIndex: 75 }} onClick={onClose}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: '8px',
          }}
        >
          <h2 className="sheet__title" style={{ margin: 0 }}>
            🍕 Pizza Mitad y Mitad
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--muted)',
              fontSize: '20px',
              cursor: 'pointer',
              padding: '4px 8px',
            }}
          >
            ✕
          </button>
        </div>

        <p className="muted-text" style={{ margin: '0 0 10px 0', fontSize: '13px' }}>
          Elegí los 2 sabores. Se cobra automáticamente el precio de la variedad más cara.
        </p>

        {combinable.length === 0 ? (
          <div
            style={{
              padding: '18px',
              textAlign: 'center',
              background: 'var(--surface-2)',
              border: '1px dashed var(--line)',
              borderRadius: '12px',
              color: 'var(--muted)',
              marginBottom: '12px',
              fontSize: '14px',
            }}
          >
            No hay pizzas combinables disponibles. Marcá tus pizzas como «Combinable mitad y mitad» en el Panel.
          </div>
        ) : (
          <>
            {combinable.length > 8 && (
              <input
                type="search"
                className="t-input"
                placeholder="Buscar sabor…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                style={{ marginBottom: '10px', minHeight: '38px' }}
              />
            )}

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '10px',
                marginBottom: '12px',
              }}
            >
              {/* Mitad 1 */}
              <div>
                <div
                  style={{
                    fontWeight: 700,
                    fontSize: '13px',
                    color: 'var(--muted)',
                    marginBottom: '6px',
                  }}
                >
                  1° Mitad
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    maxHeight: '240px',
                    overflowY: 'auto',
                    background: 'var(--surface-2)',
                    border: '1px solid var(--line)',
                    borderRadius: '10px',
                    padding: '6px',
                  }}
                >
                  {filtered.map((p) => {
                    const selected = p1Id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setP1Id(p.id)}
                        style={{
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: selected ? '1px solid var(--red)' : '1px solid transparent',
                          background: selected ? 'var(--red)' : 'transparent',
                          color: selected ? '#fff' : 'var(--text)',
                          fontWeight: selected ? 700 : 500,
                          cursor: 'pointer',
                          fontSize: '13px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '6px',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                        <small style={{ opacity: selected ? 0.95 : 0.75, whiteSpace: 'nowrap' }}>
                          {formatARS(p.price)}
                        </small>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mitad 2 */}
              <div>
                <div
                  style={{
                    fontWeight: 700,
                    fontSize: '13px',
                    color: 'var(--muted)',
                    marginBottom: '6px',
                  }}
                >
                  2° Mitad
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px',
                    maxHeight: '240px',
                    overflowY: 'auto',
                    background: 'var(--surface-2)',
                    border: '1px solid var(--line)',
                    borderRadius: '10px',
                    padding: '6px',
                  }}
                >
                  {filtered.map((p) => {
                    const selected = p2Id === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setP2Id(p.id)}
                        style={{
                          textAlign: 'left',
                          padding: '8px 10px',
                          borderRadius: '8px',
                          border: selected ? '1px solid var(--red)' : '1px solid transparent',
                          background: selected ? 'var(--red)' : 'transparent',
                          color: selected ? '#fff' : 'var(--text)',
                          fontWeight: selected ? 700 : 500,
                          cursor: 'pointer',
                          fontSize: '13px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '6px',
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                        <small style={{ opacity: selected ? 0.95 : 0.75, whiteSpace: 'nowrap' }}>
                          {formatARS(p.price)}
                        </small>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Resumen y precio */}
            <div
              style={{
                background: 'var(--surface-2)',
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid var(--line)',
                marginBottom: '12px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px',
              }}
            >
              <div>
                <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Combinación elegida:</div>
                <strong style={{ fontSize: '14px', color: 'var(--text)' }}>
                  1/2 {p1?.name ?? '—'} + 1/2 {p2?.name ?? '—'}
                </strong>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '12px', color: 'var(--muted)' }}>Precio final:</div>
                <strong style={{ fontSize: '18px', color: 'var(--price, var(--ocre))' }}>
                  {formatARS(finalPrice)}
                </strong>
              </div>
            </div>

            <button
              type="button"
              onClick={handleConfirm}
              className="t-btn t-btn--primary t-btn--block"
              disabled={!p1 || !p2}
            >
              Agregar al pedido · {formatARS(finalPrice)}
            </button>
          </>
        )}

        <button className="sheet__cancel" type="button" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
