import { useEffect, useState } from 'react';
import { formatARS, type ComboGroup, type ComboSelection, type Product } from '@pizzalog/shared';
import { useApi } from '@/lib/auth';

interface Props {
  product: Product;
  onConfirm: (result: { selections: ComboSelection[]; summaryLabel: string }) => void;
  onClose: () => void;
}

export function ComboPickerModal({ product, onConfirm, onClose }: Props) {
  const api = useApi();
  const [groups, setGroups] = useState<ComboGroup[]>(product.combo?.groups ?? []);
  const [loading, setLoading] = useState(!product.combo?.groups);
  const [picks, setPicks] = useState<Record<number, number[]>>({});

  useEffect(() => {
    if (product.combo?.groups) {
      setGroups(product.combo.groups);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void api.combos
      .get(product.id)
      .then((c) => {
        if (active) setGroups(c.groups ?? []);
      })
      .catch(() => {
        if (active) setGroups([]);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, product.id, product.combo?.groups]);

  function togglePick(group: ComboGroup, productId: number) {
    setPicks((prev) => {
      const current = prev[group.id] ?? [];
      if (current.includes(productId)) {
        return { ...prev, [group.id]: current.filter((x) => x !== productId) };
      }
      if (current.length >= group.select_count) {
        return { ...prev, [group.id]: [...current.slice(1), productId] };
      }
      return { ...prev, [group.id]: [...current, productId] };
    });
  }

  const missingCount = groups.filter(
    (g) => (picks[g.id] ?? []).length !== g.select_count,
  ).length;

  function confirm() {
    const selections: ComboSelection[] = groups.map((g) => ({
      group_id: g.id,
      product_ids: picks[g.id] ?? [],
    }));
    const pickedNames = groups.flatMap((g) =>
      (picks[g.id] ?? []).map((pid) => g.items.find((it) => it.product_id === pid)?.name ?? `#${pid}`),
    );
    const summaryLabel =
      pickedNames.length > 0 ? `${product.name} (${pickedNames.join(', ')})` : product.name;
    onConfirm({ selections, summaryLabel });
    onClose();
  }

  return (
    <div className="overlay" style={{ zIndex: 80 }} onClick={onClose}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">🎁 {product.name}</h2>
        <p className="muted-text" style={{ marginTop: 0, fontSize: 13 }}>
          Precio del combo: <strong style={{ color: 'var(--price, var(--ocre))' }}>{formatARS(product.price)}</strong>
        </p>

        {loading ? (
          <p className="muted-text">Cargando opciones del combo…</p>
        ) : groups.length === 0 ? (
          <p className="muted-text">Este combo no tiene grupos configurados. Se agregará directo.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 14 }}>
            {groups.map((g) => {
              const selected = picks[g.id] ?? [];
              const ok = selected.length === g.select_count;
              return (
                <div
                  key={g.id}
                  style={{
                    background: 'var(--surface-2)',
                    border: `1px solid ${ok ? 'var(--success)' : 'var(--line)'}`,
                    borderRadius: 12,
                    padding: 10,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 8,
                    }}
                  >
                    <strong style={{ fontSize: 14, color: 'var(--text)' }}>{g.name}</strong>
                    <span
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        color: ok ? 'var(--success)' : 'var(--ocre)',
                      }}
                    >
                      {selected.length} / {g.select_count}
                    </span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {g.items.map((it) => {
                      const active = selected.includes(it.product_id);
                      return (
                        <button
                          key={it.product_id}
                          type="button"
                          onClick={() => togglePick(g, it.product_id)}
                          style={{
                            padding: '8px 12px',
                            borderRadius: 10,
                            border: active ? '2px solid var(--red)' : '1px solid var(--line)',
                            background: active ? 'var(--red)' : 'var(--surface)',
                            color: active ? '#fff' : 'var(--text)',
                            fontSize: 13,
                            fontWeight: active ? 700 : 500,
                            cursor: 'pointer',
                          }}
                        >
                          {active ? '✓ ' : ''}
                          {it.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="t-btn t-btn--primary t-btn--block"
          disabled={loading || missingCount > 0}
          onClick={confirm}
        >
          {missingCount > 0
            ? `Completá ${missingCount} grupo(s) para agregar`
            : `Agregar combo · ${formatARS(product.price)}`}
        </button>
        <button type="button" className="sheet__cancel" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
