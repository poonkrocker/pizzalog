import type { KitchenRound, RoundStatus } from '@pizzalog/shared';
import { parseDateSafe } from '@/lib/datetime';
import { detectKdsChannel } from './kdsUtils';

const NEXT: Partial<Record<RoundStatus, { status: RoundStatus; label: string }>> = {
  pending: { status: 'preparing', label: '🔥 Empezar' },
  preparing: { status: 'ready', label: '✅ Lista' },
  ready: { status: 'served', label: '🍽️ Entregada' },
};

const STATUS_LABEL: Partial<Record<RoundStatus, string>> = {
  pending: 'Nueva',
  preparing: 'En preparación',
  ready: 'Lista',
  served: 'Servida',
};

function minutesSince(iso: string): number {
  const d = parseDateSafe(iso);
  if (!d) return 0;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
}

interface Props {
  round: KitchenRound;
  busy: boolean;
  recallMode?: boolean;
  onAdvance: (status: RoundStatus) => void;
}

export function RoundCard({ round, busy, recallMode = false, onAdvance }: Props) {
  const mins = minutesSince(round.created_at);
  const urgent = !recallMode && round.status !== 'ready' && mins >= 15;
  const warning = !recallMode && !urgent && round.status !== 'ready' && mins >= 8;
  const next = NEXT[round.status];
  const ch = detectKdsChannel(round.tables_label);

  return (
    <div
      className={`kds-card kds-card--${round.status}${urgent ? ' is-urgent' : ''}`}
      style={warning ? { borderColor: '#f59e0b' } : undefined}
    >
      <div className="kds-card__head" style={{ gap: '0.4rem', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <span
            style={{
              display: 'inline-block',
              fontSize: '0.7rem',
              fontWeight: 800,
              padding: '0.15rem 0.45rem',
              borderRadius: '999px',
              background: ch.bg,
              color: ch.color,
              letterSpacing: '0.03em',
            }}
          >
            {ch.badge}
          </span>
          <span className="kds-card__table">{round.tables_label ?? 'Mostrador'}</span>
        </div>
        <span
          className="kds-card__time"
          style={
            urgent
              ? { color: '#b91c1c', fontWeight: 800 }
              : warning
                ? { color: '#b45309', fontWeight: 700 }
                : undefined
          }
        >
          {mins === 0 ? 'recién' : `hace ${mins}′`}
        </span>
      </div>

      <div className="kds-card__sub">
        Comanda #{round.number} · {STATUS_LABEL[round.status] ?? round.status}
        {round.is_paid ? ' · ✓ Cobrada' : ''}
      </div>

      <ul className="kds-items">
        {round.items.map((it) => (
          <li key={it.id} style={{ paddingBottom: '0.2rem' }}>
            <span className="kds-qty">{it.qty}×</span> <strong>{it.name}</strong>
            {it.note && (
              <span
                className="kds-note"
                style={{
                  display: 'block',
                  marginTop: '0.15rem',
                  padding: '0.15rem 0.4rem',
                  borderRadius: '6px',
                  background: '#fef3c7',
                  color: '#92400e',
                  fontWeight: 700,
                  fontSize: '0.8rem',
                }}
              >
                📝 {it.note}
              </span>
            )}
          </li>
        ))}
      </ul>

      {round.note && <p className="kds-roundnote">📌 {round.note}</p>}

      {recallMode ? (
        <button
          className="t-btn kds-btn"
          style={{ background: '#0284c7', color: '#fff' }}
          disabled={busy}
          onClick={() => onAdvance('ready')}
        >
          ↩️ Devolver a cocina
        </button>
      ) : (
        next && (
          <div style={{ display: 'flex', gap: '0.4rem', marginTop: 'auto' }}>
            {round.status === 'ready' && (
              <button
                className="t-btn"
                style={{ flex: '0 0 auto', padding: '0.55rem 0.7rem', fontSize: '0.82rem' }}
                disabled={busy}
                onClick={() => onAdvance('preparing')}
                title="Volver a preparación"
              >
                ↩️
              </button>
            )}
            <button
              className="t-btn kds-btn"
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => onAdvance(next.status)}
            >
              {next.label}
            </button>
          </div>
        )
      )}
    </div>
  );
}
