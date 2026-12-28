import { useState } from 'react';
import { formatARS } from '@pizzalog/shared';
import { useSync } from './sync';
import { useOnline } from '@/lib/network';

export function OutboxModal({ onClose }: { onClose: () => void }) {
  const { items, isFlushing, flushNow, retryItem, discardItem } = useSync();
  const online = useOnline();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmDiscardId, setConfirmDiscardId] = useState<string | null>(null);

  async function handleRetry(id: string) {
    setBusyId(id);
    setFeedback(null);
    const res = await retryItem(id);
    setBusyId(null);
    setFeedback(res.ok ? '✓ Venta sincronizada correctamente.' : `Error: ${res.error ?? 'No se pudo enviar'}`);
  }

  async function handleDiscard(id: string) {
    setBusyId(id);
    await discardItem(id);
    setBusyId(null);
    setConfirmDiscardId(null);
    setFeedback('Venta eliminada de la cola local.');
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">Cola de sincronización ({items.length})</h2>
        <p className="muted-text" style={{ marginTop: 0, fontSize: 13 }}>
          Ventas guardadas en este dispositivo pendientes de enviar o rechazadas por el servidor.
        </p>

        {feedback && (
          <p
            style={{
              fontSize: 13,
              padding: '8px 10px',
              borderRadius: 8,
              background: feedback.startsWith('✓') ? 'rgba(108, 192, 112, 0.14)' : 'rgba(215, 56, 40, 0.14)',
              color: feedback.startsWith('✓') ? 'var(--success)' : '#f0a59b',
              marginBottom: 10,
            }}
          >
            {feedback}
          </p>
        )}

        {items.length === 0 ? (
          <p className="muted-text" style={{ textAlign: 'center', padding: '16px 0' }}>
            ✓ No hay ventas pendientes. Todo está sincronizado.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
            {items.map((item) => {
              const sale = item.payload;
              const sum = (sale.items ?? []).reduce(
                (acc, l) => acc + (Number(l.unit_price) || 0) * (Number(l.quantity) || 0),
                0,
              );
              const net = Math.max(0, sum - (Number(sale.discount) || 0));
              const isFailed = item.status === 'failed';
              const createdLabel = new Date(item.createdAt).toLocaleString('es-AR', {
                day: '2-digit',
                month: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <div
                  key={item.id}
                  style={{
                    background: 'var(--surface-2)',
                    border: `1px solid ${isFailed ? 'var(--red)' : 'var(--line)'}`,
                    borderRadius: 12,
                    padding: '10px 12px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <strong style={{ fontSize: 15, color: 'var(--text)' }}>
                      {formatARS(net)} · {sale.payment_method}
                    </strong>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: 999,
                        background: isFailed ? 'rgba(215, 56, 40, 0.2)' : 'rgba(253, 183, 64, 0.2)',
                        color: isFailed ? '#f0a59b' : 'var(--ocre)',
                      }}
                    >
                      {isFailed ? `Rechazada (${item.lastStatus ?? '4xx'})` : `Pendiente (${item.attempts} int.)`}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                    {createdLabel} · {(sale.items ?? []).length} ítem(s) · canal: {sale.channel ?? 'takeaway'}
                    {sale.cash_session_id ? ` · Turno #${sale.cash_session_id}` : ''}
                  </div>
                  {item.lastError && (
                    <div style={{ fontSize: 12, color: '#f0a59b', marginTop: 6 }}>
                      Motivo: {item.lastError}
                    </div>
                  )}

                  {confirmDiscardId === item.id ? (
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                      <button
                        type="button"
                        className="t-btn"
                        style={{ flex: 1, minHeight: 34, fontSize: 12 }}
                        onClick={() => setConfirmDiscardId(null)}
                      >
                        No, volver
                      </button>
                      <button
                        type="button"
                        className="t-btn method-btn--danger"
                        style={{ flex: 1, minHeight: 34, fontSize: 12 }}
                        disabled={busyId === item.id}
                        onClick={() => void handleDiscard(item.id)}
                      >
                        Sí, descartar venta
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                      <button
                        type="button"
                        className="t-btn t-btn--primary"
                        style={{ flex: 1, minHeight: 34, fontSize: 12 }}
                        disabled={!online || busyId === item.id || isFlushing}
                        onClick={() => void handleRetry(item.id)}
                      >
                        {busyId === item.id ? 'Enviando…' : '↻ Reintentar'}
                      </button>
                      <button
                        type="button"
                        className="t-btn"
                        style={{ minHeight: 34, fontSize: 12, padding: '0 12px', color: '#f0a59b' }}
                        disabled={busyId === item.id}
                        onClick={() => setConfirmDiscardId(item.id)}
                      >
                        Descartar
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {items.length > 0 && online && (
          <button
            type="button"
            className="t-btn t-btn--primary t-btn--block"
            disabled={isFlushing}
            onClick={() => void flushNow(true)}
            style={{ marginBottom: 8 }}
          >
            {isFlushing ? 'Sincronizando…' : 'Reintentar todas ahora'}
          </button>
        )}

        <button className="sheet__cancel" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </div>
  );
}
