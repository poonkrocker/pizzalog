import { useMemo, useState } from 'react';
import { formatARS, type FloorTable } from '@pizzalog/shared';
import type { CartLine } from '@/modules/sale/hooks';
import { useAddRound, useFloor, useOpenSession, useOpenSessions } from '@/modules/salon/hooks';

/**
 * Envío "A la cuenta" (Diferir pago / Marchar a cocina):
 * Permite mandar la comanda a cualquier Mesa o Barra del Salón (abriendo cuenta
 * si la mesa está libre o sumando a la cuenta abierta), o bien abrir/sumar a una
 * cuenta diferida de Para Llevar o Delivery.
 */
export function SendToAccountSheet({
  lines,
  channel = 'here',
  isCashOpen = true,
  globalDiscount = 0,
  initialCustomerName = '',
  initialNote = '',
  onDone,
  onClose,
}: {
  lines: CartLine[];
  channel?: 'here' | 'takeaway' | 'delivery';
  isCashOpen?: boolean;
  globalDiscount?: number;
  initialCustomerName?: string;
  initialNote?: string;
  onDone: (accountName: string, placeLabel: string) => void;
  onClose: () => void;
}) {
  const floor = useFloor();
  const sessions = useOpenSessions();
  const open = useOpenSession();
  const addRound = useAddRound();

  const [newIn, setNewIn] = useState<FloorTable | null>(null);
  const [name, setName] = useState('');
  const [pax, setPax] = useState('');
  const [deferredName, setDeferredName] = useState(initialCustomerName);
  const [deferredNote, setDeferredNote] = useState(initialNote);
  const [carryDiscount, setCarryDiscount] = useState(globalDiscount > 0);
  const [showSecondarySalon, setShowSecondarySalon] = useState(channel === 'here');
  const [showSecondaryDeferred, setShowSecondaryDeferred] = useState(channel !== 'here');
  const [error, setError] = useState<string | null>(null);

  const busy = open.isPending || addRound.isPending;

  const areas = floor.data ?? [];
  const allSessions = sessions.data ?? [];

  const subtotal = useMemo(
    () => lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0),
    [lines],
  );

  // Cuentas de Llevar / Delivery que no ocupan mesa física
  const deferredSessions = useMemo(
    () => allSessions.filter((s) => !s.table_ids || s.table_ids.length === 0),
    [allSessions],
  );

  function accountsOf(t: FloorTable) {
    return allSessions.filter((s) => (s.table_ids ?? []).includes(t.id));
  }

  function toRoundItems() {
    const ratio =
      carryDiscount && globalDiscount > 0 && subtotal > 0
        ? Math.min(1, globalDiscount / subtotal)
        : 0;

    return lines.map((l) => {
      const effectivePrice =
        ratio > 0 ? Math.max(0, Math.round(l.unitPrice * (1 - ratio))) : l.unitPrice;
      const effectivePct =
        ratio > 0
          ? Math.round(
              (1 - effectivePrice / (l.originalPrice ?? (l.unitPrice || 1))) * 1000,
            ) / 10
          : l.discountPct;

      return {
        product_id: l.product.id,
        qty: l.quantity,
        ...(l.variant ? { variant_id: l.variant.id } : {}),
        unit_price: effectivePrice,
        name: l.label,
        ...(effectivePct && effectivePct > 0 ? { discount_pct: effectivePct } : {}),
        ...(l.note ? { note: l.note } : {}),
      };
    });
  }

  async function sendToSession(sessionId: number, accountName: string, placeLabel: string) {
    setError(null);
    try {
      await addRound.mutateAsync({ sessionId, items: toRoundItems() });
      onDone(accountName, placeLabel);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo enviar la comanda');
    }
  }

  async function openDeferredAndSend(mode: 'takeaway' | 'delivery') {
    setError(null);
    const prefix = mode === 'delivery' ? '🛵 Delivery' : '🛍️ Llevar';
    const custom = deferredName.trim();
    const label = custom
      ? `${prefix}: ${custom}`
      : `${prefix} (${new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })})`;
    try {
      const r = await open.mutateAsync({
        tableIds: [],
        label,
        note: deferredNote.trim() || undefined,
      });
      await addRound.mutateAsync({
        sessionId: r.session.id,
        items: toRoundItems(),
        note: deferredNote.trim() || undefined,
      });
      onDone(label, prefix);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir la cuenta diferida');
    }
  }

  async function openTableAndSend(table: FloorTable, customLabel?: string, customPax?: number) {
    setError(null);
    try {
      const r = await open.mutateAsync({
        tableIds: [table.id],
        label: customLabel || undefined,
        partySize: customPax,
      });
      await addRound.mutateAsync({ sessionId: r.session.id, items: toRoundItems() });
      onDone(customLabel || table.label, table.label);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo abrir la cuenta');
    }
  }

  async function openAndSendFromForm() {
    if (!newIn) return;
    await openTableAndSend(
      newIn,
      name.trim() || undefined,
      pax !== '' ? Number(pax) : undefined,
    );
  }

  const deferredBlock = (
    <div
      className="acct-group"
      style={{
        border: channel !== 'here' ? '1px solid var(--ocre)' : '1px solid var(--line)',
        borderRadius: '12px',
        padding: '12px',
        marginBottom: '14px',
        background: channel !== 'here' ? 'rgba(253, 183, 64, 0.06)' : 'var(--surface-2)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: showSecondaryDeferred ? '8px' : 0,
        }}
      >
        <h3 className="acct-group__title" style={{ margin: 0 }}>
          {channel === 'delivery'
            ? '🛵 Diferir pago — Delivery'
            : channel === 'takeaway'
              ? '🛍️ Diferir pago — Para Llevar'
              : '🛍️ / 🛵 Cuentas Para Llevar o Delivery'}
        </h3>
        {channel === 'here' && (
          <button
            type="button"
            className="acct-new-link"
            style={{ padding: '4px 8px', width: 'auto' }}
            onClick={() => setShowSecondaryDeferred((v) => !v)}
          >
            {showSecondaryDeferred ? 'Ocultar' : 'Mostrar'}
          </button>
        )}
      </div>

      {showSecondaryDeferred && (
        <>
          {deferredSessions.length > 0 && (
            <div style={{ marginBottom: '10px' }}>
              <div style={{ fontSize: '12px', color: 'var(--muted)', marginBottom: '6px' }}>
                Sumar a un pedido pendiente existente:
              </div>
              {deferredSessions.map((s) => (
                <button
                  key={s.id}
                  className="bar-account"
                  disabled={busy}
                  onClick={() =>
                    void sendToSession(s.id, s.label || `Pedido #${s.id}`, s.label || 'Llevar/Delivery')
                  }
                >
                  <span className="bar-account__name">{s.label || `Pedido #${s.id}`}</span>
                  <span className="bar-account__total">{formatARS(s.subtotal ?? 0)}</span>
                </button>
              ))}
            </div>
          )}

          <div className="bar-new" style={{ marginTop: '6px' }}>
            <input
              className="t-input"
              placeholder={
                channel === 'delivery'
                  ? 'Cliente / Dirección (ej: Juan - Colón 450)'
                  : 'Nombre del cliente (ej: María - retira 21:30)'
              }
              value={deferredName}
              onChange={(e) => setDeferredName(e.target.value)}
            />
            <input
              className="t-input"
              placeholder="Nota / Teléfono (opcional)"
              value={deferredNote}
              onChange={(e) => setDeferredNote(e.target.value)}
            />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <button
                className={`t-btn ${channel === 'takeaway' ? 't-btn--primary' : 'method-btn'}`}
                disabled={busy}
                onClick={() => void openDeferredAndSend('takeaway')}
              >
                🛍️ Guardar Llevar
              </button>
              <button
                className={`t-btn ${channel === 'delivery' ? 't-btn--primary' : 'method-btn'}`}
                disabled={busy}
                onClick={() => void openDeferredAndSend('delivery')}
              >
                🛵 Guardar Delivery
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );

  const salonBlock = (
    <div
      className="acct-group"
      style={{
        border: channel === 'here' ? '1px solid var(--ocre)' : '1px solid var(--line)',
        borderRadius: '12px',
        padding: '12px',
        marginBottom: '14px',
        background: channel === 'here' ? 'rgba(253, 183, 64, 0.04)' : 'var(--surface-2)',
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: showSecondarySalon ? '10px' : 0,
        }}
      >
        <h3 className="acct-group__title" style={{ margin: 0 }}>
          🍽️ Mesas y Barras del Salón
        </h3>
        {channel !== 'here' && (
          <button
            type="button"
            className="acct-new-link"
            style={{ padding: '4px 8px', width: 'auto' }}
            onClick={() => setShowSecondarySalon((v) => !v)}
          >
            {showSecondarySalon ? 'Ocultar' : 'Mostrar salón'}
          </button>
        )}
      </div>

      {showSecondarySalon &&
        (floor.isLoading || sessions.isLoading ? (
          <p className="muted-text">Cargando salón…</p>
        ) : areas.every((a) => a.tables.length === 0) ? (
          <p className="muted-text">No hay mesas ni barras cargadas en el salón.</p>
        ) : (
          areas.map((area) => {
            if (area.tables.length === 0) return null;
            const tables = area.tables.filter((t) => t.kind !== 'bar');
            const bars = area.tables.filter((t) => t.kind === 'bar');
            return (
              <div key={area.id} style={{ marginBottom: '12px' }}>
                <div
                  style={{
                    fontSize: '12px',
                    fontWeight: 700,
                    textTransform: 'uppercase',
                    letterSpacing: '0.5px',
                    color: 'var(--muted)',
                    marginBottom: '6px',
                  }}
                >
                  {area.name}
                </div>

                {/* Mesas físicas del sector */}
                {tables.length > 0 && (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(135px, 1fr))',
                      gap: '8px',
                      marginBottom: bars.length > 0 ? '10px' : 0,
                    }}
                  >
                    {tables.map((t) => {
                      const accts = accountsOf(t);
                      const isOccupied = accts.length > 0;
                      const singleAcct = accts.length === 1 ? accts[0] : null;
                      return (
                        <div key={t.id} style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                          {accts.length > 1 ? (
                            <div
                              style={{
                                border: '1px solid var(--ocre)',
                                borderRadius: '10px',
                                padding: '6px',
                                background: 'var(--surface)',
                              }}
                            >
                              <div style={{ fontSize: '12px', fontWeight: 700, marginBottom: '4px' }}>
                                Mesa {t.label} ({accts.length} cuentas)
                              </div>
                              {accts.map((s, idx) => (
                                <button
                                  key={s.id}
                                  className="bar-account"
                                  style={{ marginBottom: '4px', padding: '6px 8px', fontSize: '12px' }}
                                  disabled={busy}
                                  onClick={() =>
                                    void sendToSession(
                                      s.id,
                                      s.label || `Cuenta ${idx + 1}`,
                                      `Mesa ${t.label}`,
                                    )
                                  }
                                >
                                  <span>{s.label || `Cuenta ${idx + 1}`}</span>
                                  <strong>{formatARS(s.subtotal ?? 0)}</strong>
                                </button>
                              ))}
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                if (singleAcct) {
                                  void sendToSession(
                                    singleAcct.id,
                                    singleAcct.label || `Mesa ${t.label}`,
                                    `Mesa ${t.label}`,
                                  );
                                } else {
                                  void openTableAndSend(t);
                                }
                              }}
                              style={{
                                textAlign: 'left',
                                padding: '10px 12px',
                                borderRadius: '10px',
                                border: isOccupied
                                  ? '1px solid var(--ocre)'
                                  : '1px solid var(--line)',
                                background: isOccupied
                                  ? 'rgba(253, 183, 64, 0.12)'
                                  : 'var(--surface)',
                                color: 'var(--text)',
                                cursor: 'pointer',
                                display: 'flex',
                                flexDirection: 'column',
                                gap: '2px',
                              }}
                            >
                              <span style={{ fontWeight: 700, fontSize: '14px' }}>
                                Mesa {t.label}
                              </span>
                              <span
                                style={{
                                  fontSize: '11px',
                                  color: isOccupied ? 'var(--ocre)' : 'var(--success)',
                                  fontWeight: 600,
                                }}
                              >
                                {singleAcct
                                  ? `Ocupada · ${formatARS(singleAcct.subtotal ?? 0)}`
                                  : 'Libre (abrir y enviar)'}
                              </span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Barras del sector */}
                {bars.map((bar) => {
                  const accounts = accountsOf(bar);
                  return (
                    <div key={bar.id} style={{ marginTop: '8px' }}>
                      <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '4px', color: 'var(--text)' }}>
                        {bar.label}
                      </div>
                      {accounts.map((s, i) => (
                        <button
                          key={s.id}
                          className="bar-account"
                          disabled={busy}
                          onClick={() =>
                            void sendToSession(s.id, s.label || `Cuenta ${i + 1}`, bar.label)
                          }
                        >
                          <span className="bar-account__name">
                            {s.label || `Cuenta ${i + 1}`}
                            {s.party_size ? <em> · {s.party_size} pers.</em> : null}
                          </span>
                          <span className="bar-account__total">{formatARS(s.subtotal ?? 0)}</span>
                        </button>
                      ))}
                      {newIn?.id === bar.id ? (
                        <div className="bar-new">
                          <input
                            className="t-input"
                            placeholder="Nombre de la cuenta («Juan», «Pareja»…)"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            autoFocus
                          />
                          <input
                            className="t-input"
                            type="number"
                            min="1"
                            placeholder="¿Cuántas personas? (opcional)"
                            value={pax}
                            onChange={(e) => setPax(e.target.value)}
                          />
                          <button
                            className="t-btn t-btn--primary t-btn--block"
                            disabled={busy}
                            onClick={() => void openAndSendFromForm()}
                          >
                            {busy ? 'Enviando…' : 'Abrir cuenta y enviar'}
                          </button>
                        </div>
                      ) : (
                        <button
                          className="acct-new-link"
                          disabled={busy}
                          onClick={() => {
                            setNewIn(bar);
                            setName('');
                            setPax('');
                          }}
                        >
                          + Nueva cuenta en {bar.label}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })
        ))}
    </div>
  );

  return (
    <div className="overlay" onClick={() => !busy && onClose()}>
      <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
        <h2 className="sheet__title">¿A qué cuenta va?</h2>

        {!isCashOpen && (
          <div
            style={{
              background: 'rgba(253, 183, 64, 0.14)',
              border: '1px solid var(--ocre)',
              borderRadius: '10px',
              padding: '10px 12px',
              marginBottom: '12px',
              fontSize: '13px',
              color: 'var(--ocre)',
            }}
          >
            ⚠️ <strong>Caja cerrada:</strong> La comanda se registrará igual y al cobrarse figurará como venta sin caja abierta.
          </div>
        )}

        {globalDiscount > 0 && (
          <div
            style={{
              background: 'rgba(253, 183, 64, 0.14)',
              border: '1px solid var(--ocre)',
              borderRadius: '10px',
              padding: '10px 12px',
              marginBottom: '12px',
              fontSize: '13px',
              color: 'var(--text)',
            }}
          >
            <div style={{ fontWeight: 700, color: 'var(--ocre)', marginBottom: '6px' }}>
              ⚠️ Descuento general de {formatARS(globalDiscount)} en el carrito
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '12px' }}>
              <input
                type="checkbox"
                checked={carryDiscount}
                onChange={(e) => setCarryDiscount(e.target.checked)}
              />
              <span>
                Trasladar este descuento proporcionalmente a los ítems de la comanda (si se destilda, se aplica al cobrar la cuenta).
              </span>
            </label>
          </div>
        )}

        {channel === 'here' ? (
          <>
            {salonBlock}
            {deferredBlock}
          </>
        ) : (
          <>
            {deferredBlock}
            {salonBlock}
          </>
        )}

        {error && <p className="t-error">{error}</p>}

        <button className="sheet__cancel" disabled={busy} onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}
