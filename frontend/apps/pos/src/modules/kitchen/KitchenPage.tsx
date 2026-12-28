import { useEffect, useMemo, useRef, useState } from 'react';
import { useOnline } from '@/lib/network';
import { playAlertTone } from '@/lib/sound';
import { RoundCard } from './RoundCard';
import { useKitchenRounds, useRecentlyServedRounds, useSetRoundStatus } from './hooks';
import { buildAllDaySummary, filterRoundsByStation, type KdsStation } from './kdsUtils';

const STATION_STORAGE_KEY = 'pizzalog.pos.kdsStation';
const SOUND_STORAGE_KEY = 'pizzalog.pos.kdsSound';

function loadSavedStation(): KdsStation {
  try {
    const v = localStorage.getItem(STATION_STORAGE_KEY);
    if (v === 'kitchen' || v === 'bar' || v === 'all') return v;
  } catch {
    // ignore storage errors
  }
  return 'all';
}

function loadSavedSound(): boolean {
  try {
    return localStorage.getItem(SOUND_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function KitchenPage() {
  const rounds = useKitchenRounds();
  const setStatus = useSetRoundStatus();
  const online = useOnline();

  const [station, setStation] = useState<KdsStation>(loadSavedStation);
  const [soundOn, setSoundOn] = useState<boolean>(loadSavedSound);
  const [showRecall, setShowRecall] = useState(false);

  const servedRounds = useRecentlyServedRounds(showRecall && online);

  // Tick cada 30s para que "hace X min" avance aunque no cambien los datos.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const changeStation = (next: KdsStation) => {
    setStation(next);
    try {
      localStorage.setItem(STATION_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(SOUND_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore
      }
      if (next) playAlertTone('kitchen');
      return next;
    });
  };

  const rawList = rounds.data ?? [];
  const filtered = useMemo(() => filterRoundsByStation(rawList, station), [rawList, station]);
  const sorted = useMemo(
    () => [...filtered].sort((a, b) => a.created_at.localeCompare(b.created_at)),
    [filtered],
  );
  const allDay = useMemo(() => buildAllDaySummary(sorted), [sorted]);

  // Alerta sonora cuando entra una nueva comanda pendiente en esta estación.
  const seenPendingRef = useRef<Set<number> | null>(null);
  useEffect(() => {
    if (!rounds.data) return;
    const currentPendingIds = sorted.filter((r) => r.status === 'pending').map((r) => r.id);
    if (seenPendingRef.current === null) {
      seenPendingRef.current = new Set(currentPendingIds);
      return;
    }
    let hasNew = false;
    for (const id of currentPendingIds) {
      if (!seenPendingRef.current.has(id)) {
        hasNew = true;
        seenPendingRef.current.add(id);
      }
    }
    if (hasNew && soundOn) {
      playAlertTone('kitchen');
    }
  }, [rounds.data, sorted, soundOn]);

  if (!online) return <div className="boot">La cocina necesita conexión.</div>;
  if (rounds.isLoading) return <div className="boot">Cargando comandas…</div>;
  if (rounds.isError) return <div className="boot">No se pudieron cargar las comandas.</div>;

  return (
    <div className="kds-page">
      <div
        className="retro-page-heading"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.6rem' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <img src="/category-icons/horno.svg" alt="" className="retro-page-heading__icon" />
          <h1>Cocina</h1>
          <span
            style={{
              fontSize: '0.82rem',
              fontWeight: 700,
              padding: '0.18rem 0.55rem',
              borderRadius: '999px',
              background: 'var(--bg-soft, #f3f4f6)',
              color: 'var(--text-muted, #6b7280)',
            }}
          >
            {sorted.length} activa{sorted.length === 1 ? '' : 's'}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="t-btn"
            style={{
              padding: '0.42rem 0.7rem',
              fontSize: '0.82rem',
              background: soundOn ? '#fef3c7' : undefined,
              color: soundOn ? '#92400e' : undefined,
              borderColor: soundOn ? '#f59e0b' : undefined,
            }}
            onClick={toggleSound}
          >
            {soundOn ? '🔔 Sonido ON' : '🔕 Silencio'}
          </button>

          <button
            type="button"
            className="t-btn"
            style={{
              padding: '0.42rem 0.75rem',
              fontSize: '0.82rem',
              background: showRecall ? '#0284c7' : undefined,
              color: showRecall ? '#fff' : undefined,
            }}
            onClick={() => setShowRecall((v) => !v)}
          >
            ↩️ Recientes (Recall)
          </button>
        </div>
      </div>

      {/* Filtro por estación */}
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
        {(
          [
            { id: 'all', label: '📋 Todas' },
            { id: 'kitchen', label: '🔥 Cocina / Horno' },
            { id: 'bar', label: '🍺 Barra / Bebidas' },
          ] as const
        ).map((tab) => {
          const active = station === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className="t-btn"
              onClick={() => changeStation(tab.id)}
              style={{
                padding: '0.4rem 0.85rem',
                fontSize: '0.85rem',
                fontWeight: active ? 800 : 600,
                background: active ? 'var(--primary, #dc2626)' : undefined,
                color: active ? '#fff' : undefined,
                borderColor: active ? 'var(--primary, #dc2626)' : undefined,
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Resumen All-Day para el pizzero */}
      {allDay.length > 0 && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            flexWrap: 'wrap',
            padding: '0.55rem 0.75rem',
            marginBottom: '0.85rem',
            borderRadius: '10px',
            background: '#fff7ed',
            border: '1px solid #fed7aa',
          }}
        >
          <span style={{ fontSize: '0.78rem', fontWeight: 800, color: '#9a3412', marginRight: '0.2rem' }}>
            🔥 EN CURSO:
          </span>
          {allDay.slice(0, 12).map((item) => (
            <span
              key={item.name}
              style={{
                fontSize: '0.82rem',
                fontWeight: 700,
                padding: '0.18rem 0.55rem',
                borderRadius: '999px',
                background: '#ffedd5',
                color: '#7c2d12',
              }}
            >
              {item.qty}× {item.name}
            </span>
          ))}
        </div>
      )}

      {/* Panel de Recall (comandas servidas recientemente) */}
      {showRecall && (
        <div
          style={{
            marginBottom: '1rem',
            padding: '0.85rem',
            borderRadius: '12px',
            background: '#f0f9ff',
            border: '1px solid #bae6fd',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
            <strong style={{ color: '#0369a1', fontSize: '0.92rem' }}>
              ↩️ Comandas entregadas recientemente (últimas 4 hs)
            </strong>
            <button
              type="button"
              className="t-btn"
              style={{ padding: '0.25rem 0.6rem', fontSize: '0.8rem' }}
              onClick={() => setShowRecall(false)}
            >
              Cerrar
            </button>
          </div>
          {servedRounds.isLoading ? (
            <p style={{ margin: 0, fontSize: '0.85rem', color: '#0369a1' }}>Cargando historial…</p>
          ) : (servedRounds.data?.length ?? 0) === 0 ? (
            <p style={{ margin: 0, fontSize: '0.85rem', color: '#0369a1' }}>
              No hay comandas entregadas en las últimas horas.
            </p>
          ) : (
            <div className="kds">
              {(servedRounds.data ?? []).map((r) => (
                <RoundCard
                  key={r.id}
                  round={r}
                  busy={setStatus.isPending}
                  recallMode
                  onAdvance={(status) => setStatus.mutate({ roundId: r.id, status })}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {sorted.length === 0 ? (
        <div className="kds-empty">
          {station === 'all'
            ? 'No hay comandas pendientes.'
            : `No hay comandas pendientes en ${station === 'bar' ? 'Barra / Bebidas' : 'Cocina / Horno'}.`}
        </div>
      ) : (
        <div className="kds">
          {sorted.map((r) => (
            <RoundCard
              key={r.id}
              round={r}
              busy={setStatus.isPending}
              onAdvance={(status) => setStatus.mutate({ roundId: r.id, status })}
            />
          ))}
        </div>
      )}
    </div>
  );
}
