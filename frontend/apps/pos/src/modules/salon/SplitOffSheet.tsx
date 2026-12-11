import { useMemo, useState } from 'react';
import { formatARS, type RoundItem, type TableSession } from '@pizzalog/shared';
import { useSplitOff } from './hooks';

interface Props {
  session: TableSession;
  onClose: () => void;
  /** Se llama con la cuenta bis recién creada (para ir a cobrarla). */
  onDone: (newSessionId: number, sourceClosed: boolean) => void;
}

/**
 * Separa productos de la cuenta a una cuenta "bis" de la misma mesa, para
 * cobrarlos por separado. No imprime comanda. Admite cantidades parciales
 * (ej.: 1 de 3 cervezas) y los descuentos viajan con el producto.
 */
export function SplitOffSheet({ session, onClose, onDone }: Props) {
  const splitOff = useSplitOff();
  const [picked, setPicked] = useState<Record<number, number>>({});
  const [error, setError] = useState<string | null>(null);

  const items: RoundItem[] = useMemo(
    () => (session.rounds ?? []).flatMap((r) => r.items.filter((it) => it.status === 'ordered')),
    [session.rounds],
  );

  const pickedLines = items.filter((it) => (picked[it.id] ?? 0) > 0);
  const pickedUnits = pickedLines.reduce((n, it) => n + (picked[it.id] ?? 0), 0);
  const pickedTotal = pickedLines.reduce((sum, it) => sum + (picked[it.id] ?? 0) * Number(it.unit_price), 0);
  const movesEverything = items.length > 0 && items.every((it) => (picked[it.id] ?? 0) === it.qty);

  function setQty(it: RoundItem, qty: number) {
    const clamped = Math.max(0, Math.min(it.qty, qty));
    setPicked((p) => ({ ...p, [it.id]: clamped }));
  }

  async function confirm() {
    setError(null);
    try {
      const r = await splitOff.mutateAsync({
        sessionId: session.id,
        items: pickedLines.map((it) => ({ item_id: it.id, qty: picked[it.id] ?? 0 })),
      });
      onDone(r.new_session.id, r.source_closed);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo separar la cuenta');
    }
  }

  return (
    <div className="overlay" style={{ zIndex: 70 }} onClick={() => !splitOff.isPending && onClose()}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">Separar a otra cuenta</h2>
        <p className="muted-text">
          Elegí lo que se cobra aparte. Pasa a una cuenta «Bis» de la misma mesa y no se imprime comanda.
        </p>

        <div className="split-off__list">
          {items.length === 0 && <p className="muted-text">La cuenta no tiene productos para separar.</p>}
          {items.map((it) => {
            const qty = picked[it.id] ?? 0;
            return (
              <div key={it.id} className={`split-off__row${qty > 0 ? ' is-picked' : ''}`}>
                <div className="split-off__info">
                  <span className="split-off__name">
                    {it.qty > 1 ? `${it.qty} × ` : ''}
                    {it.name}
                  </span>
                  <span className="split-off__price">
                    {formatARS(Number(it.unit_price))} c/u
                    {Number(it.discount_pct ?? 0) > 0 ? ` · −${Number(it.discount_pct)}%` : ''}
                  </span>
                </div>
                <div className="split-off__stepper">
                  <button type="button" className="t-btn" aria-label="Menos" disabled={qty === 0} onClick={() => setQty(it, qty - 1)}>
                    −
                  </button>
                  <strong>{qty}</strong>
                  <button type="button" className="t-btn" aria-label="Más" disabled={qty >= it.qty} onClick={() => setQty(it, qty + 1)}>
                    +
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {movesEverything && (
          <p className="muted-text">
            Vas a mover todo: la cuenta original se cierra vacía ($0, sin venta) y queda solo la «Bis».
          </p>
        )}
        {error && <p className="t-error">{error}</p>}

        <button
          className="t-btn t-btn--primary t-btn--block"
          disabled={pickedUnits === 0 || splitOff.isPending}
          onClick={() => void confirm()}
        >
          {splitOff.isPending
            ? 'Separando…'
            : pickedUnits === 0
              ? 'Elegí productos'
              : `Separar ${pickedUnits} ${pickedUnits === 1 ? 'producto' : 'productos'} · ${formatARS(pickedTotal)}`}
        </button>
        <button className="sheet__cancel" disabled={splitOff.isPending} onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
