import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  Business,
  PosConfig,
  PosDefaultChannelMode,
  PosHomeRoute,
  PosOrderChannel,
  PosPaymentFlow,
} from '@pizzalog/shared';
import { useApi } from '@/lib/auth';
import { Button, Checkbox, Field, Input, Select } from '@/ui';

const DEFAULT_POS_CONFIG: PosConfig = {
  default_channel: 'takeaway',
  enabled_channels: ['salon', 'takeaway', 'delivery'],
  default_payment_flow: 'pay_now',
  default_home_route: '/',
  waiter_can_checkout: false,
  apply_card_surcharge: false,
  quick_notes: ['Sin cebolla', 'Sin aceitunas', 'Bien cocida', 'Cortada en 8', 'Sin sal', 'Salsa aparte'],
};

const CHANNEL_LABELS: Record<PosOrderChannel, string> = {
  salon: 'Salón / Mesas',
  takeaway: 'Take Away (Para llevar)',
  delivery: 'Delivery',
};

export function PosConfigSection({ business }: { business: Business }) {
  const api = useApi();
  const qc = useQueryClient();

  const [cfg, setCfg] = useState<PosConfig>(DEFAULT_POS_CONFIG);
  const [notesText, setNotesText] = useState(DEFAULT_POS_CONFIG.quick_notes.join(', '));
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (business.pos_config) {
      const merged: PosConfig = {
        ...DEFAULT_POS_CONFIG,
        ...business.pos_config,
        enabled_channels:
          business.pos_config.enabled_channels && business.pos_config.enabled_channels.length > 0
            ? business.pos_config.enabled_channels
            : DEFAULT_POS_CONFIG.enabled_channels,
        quick_notes:
          business.pos_config.quick_notes && business.pos_config.quick_notes.length > 0
            ? business.pos_config.quick_notes
            : DEFAULT_POS_CONFIG.quick_notes,
      };
      setCfg(merged);
      setNotesText(merged.quick_notes.join(', '));
    }
  }, [business.pos_config]);

  const save = useMutation({
    mutationFn: (nextConfig: PosConfig) =>
      api.business.update({
        name: business.name,
        slug: business.slug,
        pos_config: nextConfig,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['business'] });
      setSaved(true);
      setError(null);
      setTimeout(() => setSaved(false), 3500);
    },
    onError: (err: unknown) => {
      setError(err instanceof Error ? err.message : 'No se pudo guardar la configuración del TPV');
    },
  });

  function toggleChannel(ch: PosOrderChannel) {
    setSaved(false);
    setCfg((prev) => {
      const has = prev.enabled_channels.includes(ch);
      if (has && prev.enabled_channels.length === 1) return prev;
      const next = has
        ? prev.enabled_channels.filter((x) => x !== ch)
        : [...prev.enabled_channels, ch];
      return { ...prev, enabled_channels: next };
    });
  }

  function handleSave() {
    const parsedNotes = notesText
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 20);
    save.mutate({ ...cfg, quick_notes: parsedNotes });
  }

  return (
    <section className="section-card" style={{ marginTop: '32px' }}>
      <div>
        <h2 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 4px 0' }}>
          Operación del TPV (Canal por defecto)
        </h2>
        <p className="muted-text" style={{ fontSize: '13px', margin: 0 }}>
          Definí cómo entran los pedidos por defecto en la app TPV. Cada tablet o celular puede heredar esta configuración o personalizar su propio override en Ajustes.
        </p>
      </div>

      <div style={{ marginTop: '18px', display: 'grid', gap: '16px' }}>
        <div className="form-row">
          <Field
            label="Canal por defecto al tomar un pedido"
            hint="Determina en qué modalidad arranca cada pedido nuevo."
          >
            <Select
              value={cfg.default_channel}
              onChange={(e) => {
                setSaved(false);
                setCfg((p) => ({ ...p, default_channel: e.target.value as PosDefaultChannelMode }));
              }}
            >
              <option value="salon">🍽️ Salón / Mesas</option>
              <option value="takeaway">🛍️ Take Away (Para llevar)</option>
              <option value="delivery">🛵 Delivery</option>
              <option value="remember_last">↻ Recordar último canal usado</option>
              <option value="ask_first">❓ Preguntar al iniciar cada pedido</option>
            </Select>
          </Field>

          <Field
            label="Flujo de pago por defecto (Take Away / Delivery)"
            hint="Qué acción aparece como botón principal al armar un pedido."
          >
            <Select
              value={cfg.default_payment_flow}
              onChange={(e) => {
                setSaved(false);
                setCfg((p) => ({ ...p, default_payment_flow: e.target.value as PosPaymentFlow }));
              }}
            >
              <option value="pay_now">💵 Cobrar al tomar y marchar a cocina</option>
              <option value="defer_to_account">🔥 Marchar a cocina y cobrar al entregar</option>
            </Select>
          </Field>
        </div>

        <Field
          label="Canales habilitados en el TPV"
          hint="Destildá los canales que tu local no utiliza para simplificar la pantalla de pedido."
        >
          <div className="pay-methods">
            {(['salon', 'takeaway', 'delivery'] as PosOrderChannel[]).map((ch) => (
              <Checkbox
                key={ch}
                label={CHANNEL_LABELS[ch]}
                checked={cfg.enabled_channels.includes(ch)}
                onChange={() => toggleChannel(ch)}
              />
            ))}
          </div>
        </Field>

        <div className="form-row">
          <Field
            label="Pantalla inicial al abrir el TPV"
            hint="Los usuarios con rol Cocina igual entran directo a Cocina."
          >
            <Select
              value={cfg.default_home_route}
              onChange={(e) => {
                setSaved(false);
                setCfg((p) => ({ ...p, default_home_route: e.target.value as PosHomeRoute }));
              }}
            >
              <option value="/">Inicio (Resumen y módulos)</option>
              <option value="/venta">Tomar Pedido (directo)</option>
              <option value="/salon">Cuentas y Mesas (Salón)</option>
              <option value="/cocina">Cocina (KDS)</option>
            </Select>
          </Field>

          <Field
            label="Notas rápidas de cocina (separadas por coma)"
            hint="Chips de 1 toque al cargar un producto (ej: Sin cebolla, Bien cocida)."
          >
            <Input
              value={notesText}
              onChange={(e) => {
                setSaved(false);
                setNotesText(e.target.value);
              }}
              placeholder="Sin cebolla, Sin aceitunas, Bien cocida, Cortada en 8"
            />
          </Field>
        </div>

        <div style={{ display: 'grid', gap: '8px' }}>
          <Checkbox
            label="Permitir que el rol Mozo (waiter) cobre mesas en Salón"
            checked={cfg.waiter_can_checkout}
            onChange={(e) => {
              setSaved(false);
              setCfg((p) => ({ ...p, waiter_can_checkout: e.target.checked }));
            }}
          />
          <Checkbox
            label="Aplicar recargo por tarjeta automáticamente al cobrar en TPV"
            checked={cfg.apply_card_surcharge}
            onChange={(e) => {
              setSaved(false);
              setCfg((p) => ({ ...p, apply_card_surcharge: e.target.checked }));
            }}
          />
        </div>

        {error && (
          <p className="login__error" role="alert">
            {error}
          </p>
        )}
        {saved && <p className="business-form__ok">Configuración del TPV guardada.</p>}

        <div className="form-actions">
          <Button type="button" disabled={save.isPending} onClick={handleSave}>
            {save.isPending ? 'Guardando…' : 'Guardar configuración TPV'}
          </Button>
        </div>
      </div>
    </section>
  );
}
