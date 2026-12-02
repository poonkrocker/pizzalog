import React, { useEffect, useState } from 'react';
import { parseToolsJsonResponse, toolsFetch } from './ToolsAuthGate';

declare global {
  interface Window {
    Paddle?: {
      Environment?: { set: (env: 'sandbox' | 'production') => void };
      Initialize: (opts: { token: string }) => void;
      Checkout: {
        open: (opts: {
          items: Array<{ priceId: string; quantity: number }>;
          customer?: { email: string };
          customData?: Record<string, string>;
          settings?: { displayMode?: 'overlay'; locale?: string };
        }) => void;
      };
    };
  }
}

type BillingCycle = 'monthly' | 'quarterly' | 'yearly';

interface CheckoutPublicConfig {
  environment: 'staging' | 'production';
  is_sandbox_mode?: boolean;
  product_name: string;
  yearly_enabled?: boolean;
  quarterly_enabled?: boolean;
  quarterly_label?: string;
  guarantee_days?: number;
  paddle: {
    checkout_ready: boolean;
    checkout_mode?: 'overlay' | 'payment_link';
    paddle_environment: 'sandbox' | 'production';
    currency: 'USD';
    monthly_price: string;
    yearly_price?: string | null;
    quarterly_price?: string | null;
  };
  mercadopago: {
    checkout_ready: boolean;
    currency: 'ARS';
    monthly_price: number | null;
    yearly_price?: number | null;
    quarterly_price?: number | null;
  };
  support?: {
    whatsapp_phone?: string;
    support_email?: string;
  };
}

interface CheckoutSessionResponse {
  checkout_session_id: string;
  environment: 'staging' | 'production';
  paddle_environment?: 'sandbox' | 'production';
  provider: 'paddle' | 'mercadopago';
  checkout_mode?: 'overlay' | 'payment_link';
  client_token?: string;
  price_id?: string;
  checkout_url?: string;
  expected_email: string;
}

interface CommercialPlansModalProps {
  onClose: () => void;
  userEmail?: string;
}

let paddleScriptPromise: Promise<void> | null = null;
let initializedPaddleKey = '';

function loadPaddleV2Script(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.Paddle) return Promise.resolve();
  if (paddleScriptPromise) return paddleScriptPromise;

  paddleScriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      paddleScriptPromise = null;
      reject(new Error('No se pudo cargar Paddle Checkout'));
    };
    document.head.appendChild(script);
  });
  return paddleScriptPromise;
}

function isValidBuyerEmail(email: string): boolean {
  const trimmed = email.trim();
  return trimmed.length > 3 && trimmed.length <= 190 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}

export function CommercialPlansModal({ onClose, userEmail }: CommercialPlansModalProps) {
  const [activeTab, setActiveTab] = useState<'plans' | 'faq' | 'terms'>('plans');
  const [selectedCycle, setSelectedCycle] = useState<BillingCycle>('monthly');
  const [buyerEmail, setBuyerEmail] = useState<string>(userEmail || '');
  const [configLoading, setConfigLoading] = useState<boolean>(true);
  const [remoteConfig, setRemoteConfig] = useState<CheckoutPublicConfig | null>(null);
  const [checkoutError, setCheckoutError] = useState<string>('');
  const [startingProvider, setStartingProvider] = useState<'paddle' | 'mercadopago' | null>(null);

  useEffect(() => {
    let cancelled = false;
    setConfigLoading(true);
    toolsFetch('/billing/checkout-config')
      .then((res) => parseToolsJsonResponse<{ ok?: boolean; data?: CheckoutPublicConfig }>(res))
      .then((payload) => {
        if (!cancelled && payload?.ok && payload.data) {
          setRemoteConfig(payload.data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setRemoteConfig(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setConfigLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const cleanEmail = buyerEmail.trim().toLowerCase();
  const emailValid = isValidBuyerEmail(cleanEmail);

  const yearlyEnabled = Boolean(remoteConfig?.yearly_enabled);
  const quarterlyEnabled = Boolean(remoteConfig?.quarterly_enabled);
  const quarterlyLabel = remoteConfig?.quarterly_label || 'Promo 3 Meses';
  const guaranteeDays = remoteConfig?.guarantee_days ?? 7;

  const effectiveCycle: BillingCycle =
    (selectedCycle === 'yearly' && !yearlyEnabled) || (selectedCycle === 'quarterly' && !quarterlyEnabled)
      ? 'monthly'
      : selectedCycle;

  const cycleUnitLabel =
    effectiveCycle === 'yearly' ? '/ año' : effectiveCycle === 'quarterly' ? '/ 3 meses' : '/ mes';

  const paddleBaseReady = Boolean(remoteConfig?.paddle?.checkout_ready);
  const paddlePriceUsd =
    effectiveCycle === 'yearly'
      ? remoteConfig?.paddle?.yearly_price ?? null
      : effectiveCycle === 'quarterly'
        ? remoteConfig?.paddle?.quarterly_price ?? null
        : remoteConfig?.paddle?.monthly_price || '18.99';
  const paddleCycleReady = paddleBaseReady && paddlePriceUsd !== null;

  const mpBaseReady = Boolean(remoteConfig?.mercadopago?.checkout_ready);
  const mpPriceArs =
    effectiveCycle === 'yearly'
      ? remoteConfig?.mercadopago?.yearly_price ?? null
      : effectiveCycle === 'quarterly'
        ? remoteConfig?.mercadopago?.quarterly_price ?? null
        : remoteConfig?.mercadopago?.monthly_price ?? null;
  const mpCycleReady = mpBaseReady && mpPriceArs !== null;

  const whatsappPhone = remoteConfig?.support?.whatsapp_phone || '5491100000000';
  const supportEmail = remoteConfig?.support?.support_email || 'soporte@pizzalog.net';
  const whatsappUrl = `https://wa.me/${whatsappPhone.replace(/[^0-9]/g, '')}?text=${encodeURIComponent(
    `Hola! Quisiera consultar sobre la suscripción a Pizzalog Tools.${cleanEmail ? ` Mi email es ${cleanEmail}` : ''}`
  )}`;

  const handleStartCheckout = async (provider: 'paddle' | 'mercadopago') => {
    setCheckoutError('');
    if (!emailValid) {
      setCheckoutError('Ingresá un email válido para asociar tu compra antes de continuar.');
      return;
    }

    setStartingProvider(provider);
    try {
      const res = await toolsFetch('/billing/checkout-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, cycle: effectiveCycle, email: cleanEmail }),
      });
      const payload = await parseToolsJsonResponse<{ ok?: boolean; data?: CheckoutSessionResponse; error?: string }>(res);
      if (!res.ok || !payload?.ok || !payload.data) {
        throw new Error(payload?.error || 'No se pudo iniciar el checkout seguro');
      }

      const session = payload.data;

      if (provider === 'paddle') {
        if (session.checkout_mode === 'payment_link' && session.checkout_url) {
          window.open(session.checkout_url, '_blank', 'noopener,noreferrer');
          return;
        }
        if (!session.client_token || !session.price_id) {
          throw new Error('Configuración de checkout internacional incompleta');
        }
        await loadPaddleV2Script();
        if (!window.Paddle) {
          throw new Error('Paddle Checkout no pudo inicializarse en este navegador');
        }
        const pdlEnv = session.paddle_environment === 'sandbox' ? 'sandbox' : 'production';
        const initKey = `${pdlEnv}:${session.client_token}`;
        if (initializedPaddleKey !== initKey) {
          if (pdlEnv === 'sandbox' && window.Paddle.Environment) {
            window.Paddle.Environment.set('sandbox');
          }
          window.Paddle.Initialize({ token: session.client_token });
          initializedPaddleKey = initKey;
        }
        window.Paddle.Checkout.open({
          items: [{ priceId: session.price_id, quantity: 1 }],
          customer: { email: cleanEmail },
          customData: {
            checkout_session_id: session.checkout_session_id,
          },
          settings: { displayMode: 'overlay', locale: 'es' },
        });
        return;
      }

      if (!session.checkout_url) {
        throw new Error('Configuración de checkout nacional incompleta');
      }
      window.open(session.checkout_url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setCheckoutError(err instanceof Error ? err.message : 'No se pudo abrir la pasarela de pago.');
    } finally {
      setStartingProvider(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="plans-modal-title">
      <div className="modal-panel" style={{ maxWidth: 900 }} onClick={(e) => e.stopPropagation()}>
        {remoteConfig?.is_sandbox_mode && (
          <div
            style={{
              marginBottom: 10,
              padding: '8px 12px',
              borderRadius: 8,
              background: '#1e3a8a',
              color: '#fff',
              fontSize: '0.78rem',
              fontWeight: 800,
              letterSpacing: '0.04em',
            }}
          >
            🧪 MODO PRUEBAS (SANDBOX ACTIVO) — Los pagos realizados aquí son de prueba y no realizan cargos reales.
          </div>
        )}

        <div className="modal-header">
          <div>
            <span style={{ fontSize: '0.8rem', fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Pizzalog Tools · Restaurant Profit Kit
            </span>
            <h3 id="plans-modal-title" style={{ margin: '4px 0 0' }}>Suscripción — Acceso Completo</h3>
          </div>
          <button type="button" className="btn btn--secondary" onClick={onClose} aria-label="Cerrar modal de planes">
            ✕
          </button>
        </div>

        <div style={{ display: 'flex', gap: 8, margin: '12px 0 16px', borderBottom: '1px solid var(--line)', paddingBottom: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`btn ${activeTab === 'plans' ? 'btn--primary' : 'btn--secondary'}`}
            style={{ fontSize: '0.84rem', padding: '6px 14px' }}
            onClick={() => setActiveTab('plans')}
          >
            💳 Planes y Suscripción
          </button>
          <button
            type="button"
            className={`btn ${activeTab === 'faq' ? 'btn--primary' : 'btn--secondary'}`}
            style={{ fontSize: '0.84rem', padding: '6px 14px' }}
            onClick={() => setActiveTab('faq')}
          >
            ❓ Preguntas Frecuentes
          </button>
          <button
            type="button"
            className={`btn ${activeTab === 'terms' ? 'btn--primary' : 'btn--secondary'}`}
            style={{ fontSize: '0.84rem', padding: '6px 14px' }}
            onClick={() => setActiveTab('terms')}
          >
            🛡️ Términos & Garantía {guaranteeDays > 0 ? `${guaranteeDays} Días` : ''}
          </button>
        </div>

        {activeTab === 'plans' && (
          <>
            {(quarterlyEnabled || yearlyEnabled) && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--muted)' }}>Modalidad:</span>
                <button
                  type="button"
                  className={`btn ${effectiveCycle === 'monthly' ? 'btn--primary' : 'btn--secondary'}`}
                  style={{ fontSize: '0.82rem', padding: '6px 12px' }}
                  onClick={() => setSelectedCycle('monthly')}
                >
                  Mensual
                </button>
                {quarterlyEnabled && (
                  <button
                    type="button"
                    className={`btn ${effectiveCycle === 'quarterly' ? 'btn--primary' : 'btn--secondary'}`}
                    style={{ fontSize: '0.82rem', padding: '6px 12px' }}
                    onClick={() => setSelectedCycle('quarterly')}
                  >
                    🔥 {quarterlyLabel}
                  </button>
                )}
                {yearlyEnabled && (
                  <button
                    type="button"
                    className={`btn ${effectiveCycle === 'yearly' ? 'btn--primary' : 'btn--secondary'}`}
                    style={{ fontSize: '0.82rem', padding: '6px 12px' }}
                    onClick={() => setSelectedCycle('yearly')}
                  >
                    Anual
                  </button>
                )}
              </div>
            )}

            {/* Paso obligatorio: Email del comprador antes de habilitar botones de pago */}
            <div style={{ marginBottom: 16, padding: '14px 16px', borderRadius: 10, background: 'var(--surface-alt)', border: '1px solid var(--line)' }}>
              <label style={{ display: 'block' }}>
                <span style={{ display: 'block', fontSize: '0.84rem', fontWeight: 700, marginBottom: 6 }}>
                  1. Ingresá el email con el que vas a comprar y activar tu cuenta (obligatorio):
                </span>
                <input
                  type="email"
                  required
                  placeholder="tu-email@pizzeria.com"
                  value={buyerEmail}
                  onChange={(e) => {
                    setBuyerEmail(e.target.value);
                    if (checkoutError) setCheckoutError('');
                  }}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--line)', fontSize: '0.92rem' }}
                />
              </label>
              <small style={{ display: 'block', marginTop: 6, color: 'var(--muted)', fontSize: '0.78rem' }}>
                Usá este mismo correo al completar el pago en Paddle o Mercado Pago para recibir al instante tu enlace de activación.
              </small>
            </div>

            {checkoutError && (
              <div className="alert-banner" style={{ marginBottom: 14, fontSize: '0.85rem' }}>
                {checkoutError}
              </div>
            )}

            {/* Dos tarjetas claramente separadas: Internacional (USD) vs Argentina (ARS) */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: 18, marginBottom: 18 }}>
              {/* Tarjeta 1: Checkout Internacional (Paddle USD) */}
              <div style={{ border: '2px solid var(--brand)', borderRadius: 12, padding: 22, background: 'var(--surface)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--brand)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    🌍 Internacional · Exterior
                  </div>
                  <h4 style={{ margin: '4px 0 6px', fontSize: '1.22rem' }}>
                    {effectiveCycle === 'yearly'
                      ? 'Pizzalog Tools Yearly'
                      : effectiveCycle === 'quarterly'
                        ? quarterlyLabel
                        : 'Pizzalog Tools Monthly'}
                  </h4>
                  <div style={{ margin: '12px 0 14px' }}>
                    {paddlePriceUsd !== null ? (
                      <>
                        <div style={{ fontSize: '2.05rem', fontWeight: 800, color: 'var(--ink)', lineHeight: 1 }}>
                          USD {paddlePriceUsd} <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--muted)' }}>{cycleUnitLabel}</span>
                        </div>
                        <div style={{ fontSize: '0.82rem', color: 'var(--muted)', marginTop: 4 }}>
                          Cobro seguro en dólares vía Paddle (Tarjeta internacional, PayPal, Apple Pay)
                        </div>
                      </>
                    ) : (
                      <div style={{ fontSize: '1rem', color: 'var(--muted)' }}>
                        Modalidad disponible únicamente en ciclo mensual para pagos internacionales.
                      </div>
                    )}
                  </div>
                </div>

                {configLoading ? (
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--surface-alt)', fontSize: '0.84rem', textAlign: 'center', color: 'var(--muted)' }}>
                    Verificando disponibilidad…
                  </div>
                ) : paddleCycleReady && paddlePriceUsd !== null ? (
                  <button
                    type="button"
                    onClick={() => handleStartCheckout('paddle')}
                    disabled={!emailValid || startingProvider !== null}
                    className="btn btn--primary"
                    style={{ justifyContent: 'center', padding: '12px', fontSize: '0.92rem', width: '100%' }}
                  >
                    {startingProvider === 'paddle'
                      ? 'Abriendo checkout seguro…'
                      : !emailValid
                        ? 'Ingresá tu email arriba para habilitar'
                        : `💳 Suscribirme por USD ${paddlePriceUsd} ${cycleUnitLabel} (Paddle)`}
                  </button>
                ) : (
                  <div style={{ padding: '12px', borderRadius: 8, background: 'var(--surface-alt)', border: '1px dashed var(--line)', textAlign: 'center', fontSize: '0.84rem', color: 'var(--muted)' }}>
                    <strong>Próximamente</strong> · Consultá activación por soporte directo abajo.
                  </div>
                )}
              </div>

              {/* Tarjeta 2: Checkout Nacional Argentina (Mercado Pago ARS fijo) */}
              <div style={{ border: '2px solid var(--ocre, #c97a2b)', borderRadius: 12, padding: 22, background: 'var(--surface)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: '0.74rem', fontWeight: 800, color: 'var(--ocre, #c97a2b)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                    🇦🇷 Argentina · Pago Local
                  </div>
                  <h4 style={{ margin: '4px 0 6px', fontSize: '1.22rem' }}>
                    {effectiveCycle === 'yearly'
                      ? 'Pizzalog Tools Anual'
                      : effectiveCycle === 'quarterly'
                        ? quarterlyLabel
                        : 'Pizzalog Tools Mensual'}
                  </h4>
                  <div style={{ margin: '12px 0 14px' }}>
                    {mpCycleReady && mpPriceArs !== null ? (
                      <>
                        <div style={{ fontSize: '2.05rem', fontWeight: 800, color: 'var(--ink)', lineHeight: 1 }}>
                          ${mpPriceArs.toLocaleString('es-AR')} ARS <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--muted)' }}>{cycleUnitLabel}</span>
                        </div>
                        <div style={{ fontSize: '0.82rem', color: 'var(--muted)', marginTop: 4 }}>
                          Suscripción en pesos argentinos vía Mercado Pago
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--ink)', lineHeight: 1.2 }}>
                          Suscripción Local en ARS
                        </div>
                        <div style={{ fontSize: '0.82rem', color: 'var(--muted)', marginTop: 4 }}>
                          Suscripción local mediante Mercado Pago o transferencia bancaria
                        </div>
                      </>
                    )}
                  </div>
                </div>

                {configLoading ? (
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--surface-alt)', fontSize: '0.84rem', textAlign: 'center', color: 'var(--muted)' }}>
                    Verificando disponibilidad…
                  </div>
                ) : mpCycleReady && mpPriceArs !== null ? (
                  <button
                    type="button"
                    onClick={() => handleStartCheckout('mercadopago')}
                    disabled={!emailValid || startingProvider !== null}
                    className="btn btn--ocre"
                    style={{ justifyContent: 'center', padding: '12px', fontSize: '0.92rem', width: '100%' }}
                  >
                    {startingProvider === 'mercadopago'
                      ? 'Abriendo Mercado Pago…'
                      : !emailValid
                        ? 'Ingresá tu email arriba para habilitar'
                        : `🇦🇷 Suscribirme por $${mpPriceArs.toLocaleString('es-AR')} ARS ${cycleUnitLabel}`}
                  </button>
                ) : (
                  <div style={{ padding: '12px', borderRadius: 8, background: 'var(--surface-alt)', border: '1px dashed var(--line)', textAlign: 'center', fontSize: '0.84rem', color: 'var(--muted)' }}>
                    <strong>Próximamente</strong> · Consultá activación por WhatsApp o email.
                  </div>
                )}
              </div>
            </div>

            {/* Funcionalidades incluidas + Soporte */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 16 }}>
              <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 18, background: 'var(--surface)' }}>
                <h5 style={{ margin: '0 0 8px', fontSize: '0.96rem' }}>¿Qué incluye tu suscripción?</h5>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.84rem', lineHeight: 1.65 }}>
                  <li><strong>Cost Engine Ilimitado:</strong> Fichas técnicas, mermas, densidades y fórmulas panaderas.</li>
                  <li><strong>Importador Inteligente:</strong> Planillas XLSX/CSV hasta 20 MB y listas de proveedores.</li>
                  <li><strong>Ingeniería de Menú (BCG) & Simulador:</strong> Punto de equilibrio y escenarios por rubro.</li>
                  <li><strong>Excel v2 Independiente & Respaldo Offline (.json):</strong> Tus recetas son 100% tuyas.</li>
                </ul>
              </div>

              <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: 18, background: '#fdf8f4', borderLeft: '4px solid var(--ocre)' }}>
                <h5 style={{ margin: '0 0 8px', fontSize: '0.96rem' }}>
                  🛡️ {guaranteeDays > 0 ? `Garantía ${guaranteeDays} Días & ` : ''}Soporte Humano
                </h5>
                <p style={{ margin: '0 0 10px', fontSize: '0.83rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                  Sin permanencia: cancelás cuando quieras conservando el acceso hasta fin del período abonado. ¿Consultas comerciales o pago por transferencia?
                </p>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <a href={`mailto:${supportEmail}?subject=Consulta%20Pizzalog%20Tools`} className="btn btn--secondary" style={{ fontSize: '0.8rem', padding: '6px 10px' }}>
                    ✉️ {supportEmail}
                  </a>
                  <a href={whatsappUrl} target="_blank" rel="noopener noreferrer" className="btn btn--secondary" style={{ fontSize: '0.8rem', padding: '6px 10px' }}>
                    🟢 WhatsApp Directo
                  </a>
                </div>
              </div>
            </div>
          </>
        )}

        {activeTab === 'faq' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, margin: '14px 0 20px', maxHeight: 420, overflowY: 'auto', paddingRight: 8 }}>
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '14px 16px', background: 'var(--surface)' }}>
              <h5 style={{ margin: '0 0 6px', fontSize: '0.95rem' }}>¿Necesito tener contratado Pizzalog App para usar Pizzalog Tools?</h5>
              <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                No. Pizzalog Tools es 100% independiente para cualquier pizzería o restaurante. Si además usás Pizzalog App, contás con sincronización opcional en 1 clic.
              </p>
            </div>
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '14px 16px', background: 'var(--surface)' }}>
              <h5 style={{ margin: '0 0 6px', fontSize: '0.95rem' }}>¿Cómo se activa mi cuenta luego del pago?</h5>
              <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                Una vez confirmado el pago en Paddle o Mercado Pago, recibís automáticamente en el email del pago un enlace seguro para elegir tu contraseña e ingresar al instante.
              </p>
            </div>
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: '14px 16px', background: 'var(--surface)' }}>
              <h5 style={{ margin: '0 0 6px', fontSize: '0.95rem' }}>¿Cómo cancelo mi suscripción si decido no continuar?</h5>
              <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                Podés cancelar desde el portal de cliente incluido en los comprobantes de Paddle, desde tu cuenta de Mercado Pago, o escribiendo a {supportEmail}. Mantenés el acceso completo hasta el último día del período ya abonado.
              </p>
            </div>
          </div>
        )}

        {activeTab === 'terms' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14, margin: '14px 0 20px', maxHeight: 420, overflowY: 'auto', paddingRight: 8, fontSize: '0.86rem', color: 'var(--ink)', lineHeight: 1.6 }}>
            {guaranteeDays > 0 && (
              <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 16, background: 'var(--surface)' }}>
                <h5 style={{ margin: '0 0 8px', fontSize: '1rem' }}>Garantía Incondicional de Satisfacción ({guaranteeDays} Días)</h5>
                <p style={{ margin: 0, color: 'var(--muted)' }}>
                  Si dentro de los primeros {guaranteeDays} días posteriores a tu alta inicial considerás que la herramienta no se adapta a tu restaurante, escribinos a <strong>{supportEmail}</strong> y gestionamos el reembolso del 100%.
                </p>
              </div>
            )}
            <div style={{ border: '1px solid var(--line)', borderRadius: 8, padding: 16, background: 'var(--surface)' }}>
              <h5 style={{ margin: '0 0 8px', fontSize: '1rem' }}>Renovación y Baja sin Penalidad</h5>
              <p style={{ margin: 0, color: 'var(--muted)' }}>
                La suscripción puede cancelarse en cualquier momento. Al cancelar no se realizan nuevos cargos y tu acceso permanece vigente hasta finalizar el ciclo pago en curso.
              </p>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: 14, borderTop: '1px solid var(--line)' }}>
          <button type="button" className="btn btn--secondary" onClick={onClose}>
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
