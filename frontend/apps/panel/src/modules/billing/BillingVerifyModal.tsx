import { useEffect, useId, useRef, useState } from 'react';
import type { BillingPreview } from './billingApi';

interface BillingVerifyModalProps {
  open: boolean;
  preview: BillingPreview | null;
  confirmationMethods: Array<'password' | 'pin' | 'totp'>;
  submitting: boolean;
  error: string | null;
  onClose: () => void;
  onConfirmEmit: (payload: {
    confirmation_method: 'password' | 'pin' | 'totp';
    confirmation_secret: string;
  }) => void;
}

function formatCentsArs(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return `${sign}$ ${whole.toLocaleString('es-AR')},${rem}`;
}

export function BillingVerifyModal({
  open,
  preview,
  confirmationMethods,
  submitting,
  error,
  onClose,
  onConfirmEmit,
}: BillingVerifyModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [method, setMethod] = useState<'password' | 'pin' | 'totp'>('password');
  const [secret, setSecret] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setSecret('');
      setAcknowledged(false);
      setMethod(confirmationMethods[0] ?? 'password');
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, confirmationMethods]);

  const canEmit =
    Boolean(preview) &&
    !preview?.duplicate_batch_exists &&
    (preview?.summary.group_count ?? 0) > 0 &&
    acknowledged &&
    secret.trim().length > 0 &&
    !submitting;

  return (
    <dialog
      ref={dialogRef}
      className="retro-dialog"
      aria-labelledby={titleId}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="retro-titlebar">
        <span className="retro-titlebar__left">
          <span
            className={`retro-led ${
              preview?.dry_run
                ? 'retro-led--amber'
                : preview?.environment === 'prod'
                  ? 'retro-led--red'
                  : 'retro-led--green'
            }`}
          />
          VERIFICACIÓN PREVIA A EMISIÓN · ARCA WSFEv1
        </span>
        <button
          type="button"
          className="retro-btn"
          style={{ padding: '3px 8px' }}
          onClick={onClose}
          disabled={submitting}
          aria-label="Cerrar verificación"
        >
          ✕
        </button>
      </div>

      {preview && (
        <div className="retro-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h1 id={titleId} style={{ fontSize: 18, margin: 0, fontFamily: 'var(--mono)' }}>
            CONTROL DE LOTE ANTES DE EMITIR
          </h1>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <span className={`retro-stamp ${preview.environment === 'prod' ? 'retro-stamp--prod' : 'retro-stamp--homo'}`}>
              ENTORNO: {preview.environment.toUpperCase()}
            </span>
            <span className={`retro-stamp ${preview.dry_run ? 'retro-stamp--dry' : 'retro-stamp--prod'}`}>
              {preview.dry_run ? 'DRY RUN (SIMULACIÓN)' : 'EMISIÓN REAL ARCA'}
            </span>
            <span className="retro-stamp">
              AGRUPACIÓN: {preview.grouping_mode.toUpperCase()}
            </span>
          </div>

          {preview.duplicate_batch_exists && (
            <div className="retro-alert retro-alert--error">
              BLOQUEO DE IDEMPOTENCIA: Este batch_hash ya fue emitido en el lote #{preview.existing_batch?.id}.
              No es posible emitir duplicados.
            </div>
          )}

          <div className="retro-receipt">
            <div className="retro-receipt__row">
              <span>ARCHIVO ORIGEN</span>
              <strong>{preview.source_filename}</strong>
            </div>
            <div className="retro-receipt__row">
              <span>SHA-256 ARCHIVO</span>
              <code>{preview.source_file_sha256.slice(0, 20)}…</code>
            </div>
            <div className="retro-receipt__row">
              <span>BATCH HASH (ÚNICO)</span>
              <code>{preview.batch_hash.slice(0, 24)}…</code>
            </div>
            <div className="retro-receipt__row">
              <span>PERÍODO CUBIERTO</span>
              <strong>
                {preview.period_start ?? '—'} → {preview.period_end ?? '—'}
              </strong>
            </div>
            <div className="retro-receipt__row">
              <span>COMPROBANTES A EMITIR (LOTES)</span>
              <strong>
                {preview.summary.group_count} (PV {String(preview.pto_vta).padStart(4, '0')} · Tipo {preview.cbte_tipo})
              </strong>
            </div>
            <div className="retro-receipt__row">
              <span>OPERACIONES INCLUIDAS</span>
              <strong>{preview.summary.operation_count}</strong>
            </div>
            <div className="retro-receipt__row">
              <span>EXCLUIDAS POR account_fund</span>
              <span>
                {preview.summary.excluded_account_fund_count} ({formatCentsArs(preview.summary.excluded_account_fund_cents)})
              </span>
            </div>
            <div className="retro-receipt__row">
              <span>EXCLUIDAS YA FACTURADAS</span>
              <span>
                {preview.summary.excluded_already_billed_count} ({formatCentsArs(preview.summary.excluded_already_billed_cents)})
              </span>
            </div>
            <div className="retro-receipt__row">
              <span>EXCLUIDAS MANUALMENTE</span>
              <span>{preview.summary.excluded_manual_count}</span>
            </div>
            <div className="retro-receipt__row retro-receipt__row--strong">
              <span>TOTAL BRUTO A FACTURAR</span>
              <span>{formatCentsArs(preview.summary.total_gross_cents)}</span>
            </div>
            <div className="retro-receipt__row">
              <span>TOTAL COMISIONES MP</span>
              <span>{formatCentsArs(preview.summary.total_fee_cents)}</span>
            </div>
            <div className="retro-receipt__row retro-receipt__row--strong">
              <span>TOTAL NETO LIQUIDADO</span>
              <span>{formatCentsArs(preview.summary.total_net_cents)}</span>
            </div>
          </div>

          <div
            style={{
              background: '#ebe0c7',
              border: '1.5px solid #231f20',
              padding: 12,
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <div style={{ fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 700 }}>
              CONFIRMACIÓN EXPLÍCITA DEL OPERADOR (STEP-UP)
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.5fr', gap: 10 }}>
              <label>
                <span style={{ display: 'block', fontSize: 11, fontFamily: 'var(--mono)', marginBottom: 4 }}>
                  MÉTODO
                </span>
                <select
                  className="retro-select"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as 'password' | 'pin' | 'totp')}
                  disabled={submitting}
                >
                  {confirmationMethods.map((m) => (
                    <option key={m} value={m}>
                      {m === 'password' ? 'Contraseña de usuario' : m === 'pin' ? 'PIN operativo' : 'Código TOTP (6 dígitos)'}
                    </option>
                  ))}
                </select>
              </label>

              <label>
                <span style={{ display: 'block', fontSize: 11, fontFamily: 'var(--mono)', marginBottom: 4 }}>
                  {method === 'password'
                    ? 'RE-INGRESÁ TU CONTRASEÑA'
                    : method === 'pin'
                      ? 'PIN OPERATIVO'
                      : 'CÓDIGO TOTP (6 DÍGITOS)'}
                </span>
                <input
                  type={method === 'totp' ? 'text' : 'password'}
                  inputMode={method === 'totp' || method === 'pin' ? 'numeric' : undefined}
                  autoComplete="current-password"
                  className="retro-input"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={method === 'totp' ? '000000' : '••••••••'}
                  disabled={submitting}
                />
              </label>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontFamily: 'var(--mono)', fontSize: 12, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                disabled={submitting}
              />
              <span>
                Confirmo haber verificado el período, montos, exclusiones y hash del lote antes de emitir.
              </span>
            </label>
          </div>

          {error && <div className="retro-alert retro-alert--error">{error}</div>}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
            <button
              type="button"
              className="retro-btn"
              autoFocus
              onClick={onClose}
              disabled={submitting}
            >
              Cancelar
            </button>
            <button
              type="button"
              className="retro-btn retro-btn--primary"
              disabled={!canEmit}
              onClick={() =>
                onConfirmEmit({
                  confirmation_method: method,
                  confirmation_secret: secret,
                })
              }
            >
              {submitting
                ? 'Emitiendo...'
                : preview.dry_run
                  ? 'Simular emisión (Dry Run)'
                  : 'Emitir en ARCA'}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
