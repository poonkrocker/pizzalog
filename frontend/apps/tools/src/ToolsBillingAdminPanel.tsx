import React, { useEffect, useState, type FormEvent } from 'react';
import { parseToolsJsonResponse, toolsFetch } from './ToolsAuthGate';

const ADMIN_TOKEN_KEY = 'pizzalog_tools_admin_token';

interface BillingConfigResponse {
  webhook_urls: {
    paddle: string;
    mercadopago: string;
    lemonsqueezy_legacy: string;
  };
  recommended_events: {
    paddle: string[];
    mercadopago: string[];
  };
  settings: {
    paddle_enabled: boolean;
    paddle_environment: 'production' | 'sandbox';
    paddle_client_token: string;
    paddle_monthly_price_id: string;
    paddle_yearly_price_id: string;
    paddle_monthly_checkout_url: string;
    paddle_yearly_checkout_url: string;
    has_paddle_webhook_secret: boolean;
    paddle_webhook_secret_masked: string;
    has_paddle_api_key: boolean;
    paddle_api_key_masked: string;

    mercadopago_enabled: boolean;
    mercadopago_monthly_url: string;
    mercadopago_yearly_url: string;
    mercadopago_monthly_plan_id: string;
    mercadopago_yearly_plan_id: string;
    has_mercadopago_access_token: boolean;
    mercadopago_access_token_masked: string;
    has_mercadopago_webhook_secret: boolean;
    mercadopago_webhook_secret_masked: string;

    tools_public_url: string;
    whatsapp_phone: string;
    support_email: string;
  };
  checklist: {
    paddle_checkout_configured: boolean;
    paddle_mode: 'overlay_v2' | 'payment_links' | 'unconfigured';
    paddle_secret_configured: boolean;
    paddle_ready: boolean;
    mercadopago_checkout_configured: boolean;
    mercadopago_token_configured: boolean;
    mercadopago_ready: boolean;
  };
}

interface BillingOverviewResponse {
  stats: {
    total_accounts: number;
    active_accounts: number;
    paddle_active: number;
    mercadopago_active: number;
    webhook_events_total: number;
  };
  accounts: Array<{
    account_id: number;
    email: string;
    name: string;
    environment: string;
    is_active: boolean;
    expires_at: string | null;
    has_password: boolean;
    has_pending_activation: boolean;
    provider: string;
    provider_subscription_id: string | null;
    plan: string | null;
    sub_status: string | null;
    current_period_end: string | null;
  }>;
  events: Array<{
    id: number;
    provider: string;
    event_id: string;
    event_type: string;
    processed_at: string;
    summary_email: string;
    summary_plan: string;
  }>;
}

interface WebhookSimResult {
  provider: 'paddle' | 'mercadopago';
  mode: 'dry_run' | 'execute';
  signature_configured: boolean;
  signature_verified: boolean;
  access_token_configured?: boolean;
  resolved: {
    event_type: string;
    email: string;
    plan: string;
    matched_by: string;
    status: string;
    period_end: string;
    action: string;
  };
  provisioned?: {
    account_id: number;
    is_new: boolean;
    activation_link?: string | null;
  } | null;
}

function extractMpPlanIdFromUrl(input: string): string {
  const m = input.trim().match(/[?&]preapproval_plan_id=([a-zA-Z0-9_-]+)/);
  return m ? m[1] : '';
}

async function adminApi<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  headers.set('Authorization', `Bearer ${token}`);
  const res = await toolsFetch(path, { ...init, headers });
  const payload = await parseToolsJsonResponse<{ ok?: boolean; data?: T; error?: string }>(res);
  if (!res.ok || !payload?.ok || payload.data === undefined) {
    throw new Error(payload?.error || `Error HTTP ${res.status}`);
  }
  return payload.data;
}

export function ToolsBillingAdminPanel({ onExit }: { onExit: () => void }) {
  const [adminToken, setAdminToken] = useState<string | null>(() => {
    try { return sessionStorage.getItem(ADMIN_TOKEN_KEY); } catch { return null; }
  });
  const [adminName, setAdminName] = useState<string>('');
  const [checkingAuth, setCheckingAuth] = useState<boolean>(Boolean(adminToken));
  const [loginUser, setLoginUser] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [signingIn, setSigningIn] = useState(false);

  const [tab, setTab] = useState<'guide' | 'paddle' | 'mercadopago' | 'tester'>('guide');
  const [cfg, setCfg] = useState<BillingConfigResponse | null>(null);
  const [overview, setOverview] = useState<BillingOverviewResponse | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>('');

  // Editable form fields
  const [paddleEnabled, setPaddleEnabled] = useState(true);
  const [paddleEnv, setPaddleEnv] = useState<'production' | 'sandbox'>('production');
  const [paddleClientToken, setPaddleClientToken] = useState('');
  const [paddleMonthlyPriceId, setPaddleMonthlyPriceId] = useState('');
  const [paddleYearlyPriceId, setPaddleYearlyPriceId] = useState('');
  const [paddleMonthlyUrl, setPaddleMonthlyUrl] = useState('');
  const [paddleYearlyUrl, setPaddleYearlyUrl] = useState('');
  const [paddleWebhookSecret, setPaddleWebhookSecret] = useState('');
  const [paddleApiKey, setPaddleApiKey] = useState('');

  const [mpEnabled, setMpEnabled] = useState(true);
  const [mpMonthlyUrl, setMpMonthlyUrl] = useState('');
  const [mpYearlyUrl, setMpYearlyUrl] = useState('');
  const [mpMonthlyPlanId, setMpMonthlyPlanId] = useState('');
  const [mpYearlyPlanId, setMpYearlyPlanId] = useState('');
  const [mpAccessToken, setMpAccessToken] = useState('');
  const [mpWebhookSecret, setMpWebhookSecret] = useState('');

  const [toolsPublicUrl, setToolsPublicUrl] = useState('https://tools.pizzalog.net');
  const [whatsappPhone, setWhatsappPhone] = useState('5491100000000');
  const [supportEmail, setSupportEmail] = useState('soporte@pizzalog.net');

  // Webhook simulator state
  const [simProvider, setSimProvider] = useState<'paddle' | 'mercadopago'>('paddle');
  const [simPlan, setSimPlan] = useState<'monthly' | 'yearly'>('yearly');
  const [simEventKind, setSimEventKind] = useState<'purchase' | 'cancel'>('purchase');
  const [simMode, setSimMode] = useState<'dry_run' | 'execute'>('dry_run');
  const [simEmail, setSimEmail] = useState('prueba.checkout@example.test');
  const [simName, setSimName] = useState('Pizzería Prueba Webhook');
  const [runningSim, setRunningSim] = useState(false);
  const [simResult, setSimResult] = useState<WebhookSimResult | null>(null);

  // Manual account creation & activation links
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualPassword, setManualPassword] = useState('');
  const [creatingManual, setCreatingManual] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<{ email: string; url: string } | null>(null);

  const hydrateForm = (data: BillingConfigResponse) => {
    setCfg(data);
    const s = data.settings;
    setPaddleEnabled(s.paddle_enabled);
    setPaddleEnv(s.paddle_environment);
    setPaddleClientToken(s.paddle_client_token);
    setPaddleMonthlyPriceId(s.paddle_monthly_price_id);
    setPaddleYearlyPriceId(s.paddle_yearly_price_id);
    setPaddleMonthlyUrl(s.paddle_monthly_checkout_url);
    setPaddleYearlyUrl(s.paddle_yearly_checkout_url);
    setPaddleWebhookSecret('');
    setPaddleApiKey('');

    setMpEnabled(s.mercadopago_enabled);
    setMpMonthlyUrl(s.mercadopago_monthly_url);
    setMpYearlyUrl(s.mercadopago_yearly_url);
    setMpMonthlyPlanId(s.mercadopago_monthly_plan_id);
    setMpYearlyPlanId(s.mercadopago_yearly_plan_id);
    setMpAccessToken('');
    setMpWebhookSecret('');

    setToolsPublicUrl(s.tools_public_url);
    setWhatsappPhone(s.whatsapp_phone);
    setSupportEmail(s.support_email);
  };

  const loadAll = async (tokenToUse: string) => {
    setLoadingData(true);
    try {
      const [cfgData, ovData] = await Promise.all([
        adminApi<BillingConfigResponse>('/tools/admin/billing/config', tokenToUse),
        adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', tokenToUse),
      ]);
      hydrateForm(cfgData);
      setOverview(ovData);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo cargar la consola de pagos' });
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    if (!adminToken) {
      setCheckingAuth(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const me = await adminApi<{ user?: { name?: string; role?: string }; name?: string; role?: string }>('/auth/me', adminToken);
        const u = me.user ?? me;
        if (u.role !== 'admin') {
          throw new Error('Tu usuario no tiene rol de administrador general (admin).');
        }
        if (!cancelled) {
          setAdminName(u.name || 'Administrador');
          setCheckingAuth(false);
          await loadAll(adminToken);
        }
      } catch {
        if (!cancelled) {
          try { sessionStorage.removeItem(ADMIN_TOKEN_KEY); } catch { /* ignore */ }
          setAdminToken(null);
          setCheckingAuth(false);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [adminToken]);

  const handleAdminLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setSigningIn(true);
    try {
      const res = await toolsFetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: loginUser.trim(), email: loginUser.trim(), password: loginPassword }),
      });
      const payload = await parseToolsJsonResponse<{ ok?: boolean; data?: { token?: string; user?: { name?: string; role?: string } }; error?: string }>(res);
      if (!res.ok || !payload?.ok || !payload.data?.token) {
        throw new Error(payload?.error || 'Credenciales de administrador inválidas');
      }
      if (payload.data.user?.role && payload.data.user.role !== 'admin') {
        throw new Error('Esta consola requiere una cuenta con rol admin.');
      }
      try { sessionStorage.setItem(ADMIN_TOKEN_KEY, payload.data.token); } catch { /* ignore */ }
      setAdminName(payload.data.user?.name || loginUser.trim());
      setLoginPassword('');
      setAdminToken(payload.data.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'No se pudo iniciar sesión');
    } finally {
      setSigningIn(false);
    }
  };

  const handleLogoutAdmin = () => {
    try { sessionStorage.removeItem(ADMIN_TOKEN_KEY); } catch { /* ignore */ }
    setAdminToken(null);
    setCfg(null);
    setOverview(null);
  };

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2200);
    } catch {
      setBanner({ kind: 'err', text: 'No se pudo copiar automáticamente; seleccioná el texto manualmente.' });
    }
  };

  const handleSaveConfig = async (e: FormEvent, clearSecretField?: string) => {
    e.preventDefault();
    if (!adminToken) return;
    setSavingCfg(true);
    setBanner(null);
    try {
      const updated = await adminApi<BillingConfigResponse>('/tools/admin/billing/config', adminToken, {
        method: 'POST',
        body: JSON.stringify({
          paddle_enabled: paddleEnabled,
          paddle_environment: paddleEnv,
          paddle_client_token: paddleClientToken,
          paddle_monthly_price_id: paddleMonthlyPriceId,
          paddle_yearly_price_id: paddleYearlyPriceId,
          paddle_monthly_checkout_url: paddleMonthlyUrl,
          paddle_yearly_checkout_url: paddleYearlyUrl,
          paddle_webhook_secret: paddleWebhookSecret,
          paddle_api_key: paddleApiKey,

          mercadopago_enabled: mpEnabled,
          mercadopago_monthly_url: mpMonthlyUrl,
          mercadopago_yearly_url: mpYearlyUrl,
          mercadopago_monthly_plan_id: mpMonthlyPlanId,
          mercadopago_yearly_plan_id: mpYearlyPlanId,
          mercadopago_access_token: mpAccessToken,
          mercadopago_webhook_secret: mpWebhookSecret,

          tools_public_url: toolsPublicUrl,
          whatsapp_phone: whatsappPhone,
          support_email: supportEmail,
          ...(clearSecretField ? { [`clear_${clearSecretField}`]: true } : {}),
        }),
      });
      hydrateForm(updated);
      setBanner({ kind: 'ok', text: 'Configuración de checkouts y webhooks guardada correctamente.' });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Error al guardar configuración' });
    } finally {
      setSavingCfg(false);
    }
  };

  const handleRunSimulation = async (e: FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setRunningSim(true);
    setBanner(null);
    try {
      const res = await adminApi<WebhookSimResult>('/tools/admin/billing/test-webhook', adminToken, {
        method: 'POST',
        body: JSON.stringify({
          provider: simProvider,
          plan: simPlan,
          event_kind: simEventKind,
          mode: simMode,
          email: simEmail,
          name: simName,
        }),
      });
      setSimResult(res);
      if (simMode === 'execute') {
        const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
        setOverview(ov);
      }
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Falló la simulación de webhook' });
    } finally {
      setRunningSim(false);
    }
  };

  const handleGenerateActivation = async (accountId: number, sendEmail: boolean) => {
    if (!adminToken) return;
    try {
      const res = await adminApi<{ email: string; activation_link: string; email_sent: boolean }>(
        '/tools/admin/billing/resend-activation',
        adminToken,
        {
          method: 'POST',
          body: JSON.stringify({ account_id: accountId, send_email: sendEmail }),
        }
      );
      setGeneratedLink({ email: res.email, url: res.activation_link });
      await copyText(`act-${accountId}`, res.activation_link);
      setBanner({
        kind: 'ok',
        text: sendEmail
          ? `Link de activación copiado y enviado por email a ${res.email}.`
          : `Link de activación copiado al portapapeles para ${res.email}.`,
      });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo generar el link de activación' });
    }
  };

  const handleManualAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setCreatingManual(true);
    setBanner(null);
    try {
      await adminApi('/tools/admin/accounts', adminToken, {
        method: 'POST',
        body: JSON.stringify({
          email: manualEmail,
          name: manualName,
          password: manualPassword,
          environment: 'production',
        }),
      });
      setManualEmail('');
      setManualName('');
      setManualPassword('');
      setBanner({ kind: 'ok', text: 'Cuenta manual de Pizzalog Tools activada correctamente.' });
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo dar de alta la cuenta' });
    } finally {
      setCreatingManual(false);
    }
  };

  if (checkingAuth) {
    return (
      <main className="tools-auth">
        <section className="tools-auth-card">
          <div className="tools-auth-kicker">Pizzalog Tools · Administración</div>
          <h1>Verificando sesión de administrador…</h1>
        </section>
      </main>
    );
  }

  if (!adminToken) {
    return (
      <main className="tools-auth">
        <form className="tools-auth-card" style={{ maxWidth: 460 }} onSubmit={handleAdminLogin}>
          <div className="tools-auth-kicker">Pizzalog Tools · Consola de Pagos & Webhooks</div>
          <h1>Acceso Administrador</h1>
          <p>Ingresá con tu usuario administrador de Pizzalog para vincular los checkouts de Paddle (internacional) y Mercado Pago (nacional) con tus webhooks.</p>
          <label className="field">
            <span>Usuario o Email Administrador</span>
            <input
              type="text"
              autoComplete="username"
              required
              value={loginUser}
              onChange={(e) => setLoginUser(e.target.value)}
            />
          </label>
          <label className="field">
            <span>Contraseña</span>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
            />
          </label>
          {authError && <div className="alert-banner">{authError}</div>}
          <button className="btn btn--primary tools-auth-submit" type="submit" disabled={signingIn}>
            {signingIn ? 'Verificando…' : 'Entrar al Panel de Pagos'}
          </button>
          <div style={{ marginTop: 14, textAlign: 'center' }}>
            <button type="button" className="link" onClick={onExit}>
              ← Volver a Pizzalog Tools
            </button>
          </div>
        </form>
      </main>
    );
  }

  const detectedMpMonthlyId = mpMonthlyPlanId || extractMpPlanIdFromUrl(mpMonthlyUrl);
  const detectedMpYearlyId = mpYearlyPlanId || extractMpPlanIdFromUrl(mpYearlyUrl);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #f6f3ee)', color: 'var(--ink, #1f1a17)', padding: '24px 16px 56px' }}>
      <div style={{ maxWidth: 1120, margin: '0 auto' }}>
        {/* Header */}
        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 20, padding: '18px 22px', background: '#fff', borderRadius: 14, border: '1px solid var(--line, #e5ddd3)', boxShadow: '0 4px 14px rgba(0,0,0,0.04)' }}>
          <div>
            <div style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--brand, #b93829)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Pizzalog Tools · Panel de Administración Comercial
            </div>
            <h1 style={{ margin: '4px 0 0', fontSize: '1.45rem' }}>
              Pasarelas de Pago & Vinculación de Webhooks
            </h1>
            <div style={{ fontSize: '0.84rem', color: 'var(--muted, #6d6259)', marginTop: 2 }}>
              Sesión activa: <strong>{adminName}</strong> · Paddle (Internacional) + Mercado Pago (Nacional)
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--secondary" onClick={() => adminToken && loadAll(adminToken)} disabled={loadingData}>
              {loadingData ? 'Actualizando…' : '↻ Refrescar estado'}
            </button>
            <button type="button" className="btn btn--secondary" onClick={onExit}>
              Ir a Pizzalog Tools
            </button>
            <button type="button" className="btn btn--secondary" onClick={handleLogoutAdmin}>
              Cerrar sesión admin
            </button>
          </div>
        </header>

        {banner && (
          <div
            style={{
              marginBottom: 16,
              padding: '12px 16px',
              borderRadius: 10,
              fontWeight: 600,
              fontSize: '0.9rem',
              background: banner.kind === 'ok' ? '#ecfdf5' : '#fef2f2',
              color: banner.kind === 'ok' ? '#065f46' : '#991b1b',
              border: `1px solid ${banner.kind === 'ok' ? '#a7f3d0' : '#fecaca'}`,
            }}
          >
            {banner.text}
          </div>
        )}

        {/* Navigation Tabs */}
        <nav style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
          {[
            { id: 'guide', label: '🔗 1. Estado & Guía Paso a Paso' },
            { id: 'paddle', label: '🌍 2. Paddle (Compras Internacionales)' },
            { id: 'mercadopago', label: '🇦🇷 3. Mercado Pago (Compras Nacionales)' },
            { id: 'tester', label: '🧪 4. Probador de Webhooks & Suscripciones' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`btn ${tab === item.id ? 'btn--primary' : 'btn--secondary'}`}
              style={{ padding: '10px 16px', fontSize: '0.88rem' }}
              onClick={() => setTab(item.id as typeof tab)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* TAB 1: GUIDE & READINESS */}
        {tab === 'guide' && cfg && (
          <div style={{ display: 'grid', gap: 18 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 18 }}>
              {/* Card Paddle */}
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: `2px solid ${cfg.checklist.paddle_ready ? '#10b981' : '#f59e0b'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <h3 style={{ margin: 0, fontSize: '1.12rem' }}>🌍 Paddle Billing v2 (Internacional)</h3>
                  <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: '0.75rem', fontWeight: 800, background: cfg.checklist.paddle_ready ? '#d1fae5' : '#fef3c7', color: cfg.checklist.paddle_ready ? '#065f46' : '#92400e' }}>
                    {cfg.checklist.paddle_ready ? 'LISTO' : 'PENDIENTE CONFIGURAR'}
                  </span>
                </div>
                <p style={{ margin: '0 0 14px', fontSize: '0.86rem', color: 'var(--muted)' }}>
                  Cobra en USD con tarjeta internacional, PayPal, Apple Pay y Google Pay actuando como Merchant of Record.
                </p>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                  <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                    URL DE WEBHOOK PARA PEGAR EN PADDLE (Developer Tools → Notifications):
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <code style={{ flex: 1, fontSize: '0.82rem', background: '#fff', padding: '7px 10px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                      {cfg.webhook_urls.paddle}
                    </code>
                    <button type="button" className="btn btn--primary" style={{ padding: '7px 12px', fontSize: '0.8rem' }} onClick={() => copyText('wh-paddle', cfg.webhook_urls.paddle)}>
                      {copiedKey === 'wh-paddle' ? '✓ Copiado' : 'Copiar URL'}
                    </button>
                  </div>
                </div>

                <ul style={{ margin: '0 0 14px', paddingLeft: 20, fontSize: '0.85rem', lineHeight: 1.75 }}>
                  <li>
                    {cfg.checklist.paddle_checkout_configured ? '✅' : '⚠️'}{' '}
                    <strong>Checkout vinculado:</strong>{' '}
                    {cfg.checklist.paddle_mode === 'overlay_v2'
                      ? 'Overlay Paddle.js v2 activo (envía email y plan en custom_data)'
                      : cfg.checklist.paddle_mode === 'payment_links'
                        ? 'Payment Links directos configurados'
                        : 'Falta cargar Client Token + Price IDs (pri_...) o links'}
                  </li>
                  <li>
                    {cfg.checklist.paddle_secret_configured ? '✅' : '⚠️'}{' '}
                    <strong>Firma HMAC (`Paddle-Signature`):</strong>{' '}
                    {cfg.checklist.paddle_secret_configured ? `Guardada (${cfg.settings.paddle_webhook_secret_masked})` : 'Falta cargar el Webhook Secret (pdl_ntfset_...)'}
                  </li>
                  <li>
                    <strong>Eventos a marcar en Paddle:</strong>{' '}
                    <span style={{ fontFamily: 'monospace', fontSize: '0.79rem' }}>
                      {cfg.recommended_events.paddle.join(', ')}
                    </span>
                  </li>
                </ul>

                <button type="button" className="btn btn--secondary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setTab('paddle')}>
                  Configurar Paddle →
                </button>
              </section>

              {/* Card Mercado Pago */}
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: `2px solid ${cfg.checklist.mercadopago_ready ? '#10b981' : '#f59e0b'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <h3 style={{ margin: 0, fontSize: '1.12rem' }}>🇦🇷 Mercado Pago (Compras Nacionales)</h3>
                  <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: '0.75rem', fontWeight: 800, background: cfg.checklist.mercadopago_ready ? '#d1fae5' : '#fef3c7', color: cfg.checklist.mercadopago_ready ? '#065f46' : '#92400e' }}>
                    {cfg.checklist.mercadopago_ready ? 'LISTO' : 'PENDIENTE CONFIGURAR'}
                  </span>
                </div>
                <p style={{ margin: '0 0 14px', fontSize: '0.86rem', color: 'var(--muted)' }}>
                  Cobra en pesos argentinos con dinero en cuenta, débito o crédito mediante planes de suscripción (`preapproval_plan_id`) o pagos únicos.
                </p>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                  <div style={{ fontSize: '0.76rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                    URL DE WEBHOOK PARA PEGAR EN MERCADO PAGO (Tus integraciones → Webhooks):
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <code style={{ flex: 1, fontSize: '0.82rem', background: '#fff', padding: '7px 10px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                      {cfg.webhook_urls.mercadopago}
                    </code>
                    <button type="button" className="btn btn--primary" style={{ padding: '7px 12px', fontSize: '0.8rem' }} onClick={() => copyText('wh-mp', cfg.webhook_urls.mercadopago)}>
                      {copiedKey === 'wh-mp' ? '✓ Copiado' : 'Copiar URL'}
                    </button>
                  </div>
                </div>

                <ul style={{ margin: '0 0 14px', paddingLeft: 20, fontSize: '0.85rem', lineHeight: 1.75 }}>
                  <li>
                    {cfg.checklist.mercadopago_checkout_configured ? '✅' : '⚠️'}{' '}
                    <strong>Links / Planes de Checkout:</strong>{' '}
                    {cfg.checklist.mercadopago_checkout_configured ? 'Configurados con detección automática de ID de plan' : 'Falta pegar links de suscripción Mensual / Anual'}
                  </li>
                  <li>
                    {cfg.checklist.mercadopago_token_configured ? '✅' : '⚠️'}{' '}
                    <strong>Access Token verificador:</strong>{' '}
                    {cfg.checklist.mercadopago_token_configured ? `Guardado (${cfg.settings.mercadopago_access_token_masked})` : 'Falta cargar Access Token (APP_USR-...)'}
                  </li>
                  <li>
                    <strong>Eventos a marcar en Mercado Pago:</strong>{' '}
                    <span style={{ fontFamily: 'monospace', fontSize: '0.79rem' }}>
                      Pagos (`payment`) y Planes y suscripciones (`subscription_preapproval`)
                    </span>
                  </li>
                </ul>

                <button type="button" className="btn btn--secondary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setTab('mercadopago')}>
                  Configurar Mercado Pago →
                </button>
              </section>
            </div>

            {/* Explicación visual del flujo Checkout -> Webhook */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line, #e5ddd3)' }}>
              <h3 style={{ margin: '0 0 10px', fontSize: '1.05rem' }}>¿Cómo queda vinculada automáticamente cada compra con su cuenta?</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14, fontSize: '0.85rem', lineHeight: 1.55 }}>
                <div style={{ padding: 14, borderRadius: 10, background: '#faf7f2', border: '1px solid #ebe3d6' }}>
                  <strong>1. En el Checkout</strong>
                  <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>
                    El comprador elige <em>Mensual</em> o <em>Anual</em> e ingresa su email. En Paddle enviamos ese email y el plan en `custom_data` junto al `price_id` (`pri_...`). En Mercado Pago viajamos con el `preapproval_plan_id` y `external_reference`.
                  </p>
                </div>
                <div style={{ padding: 14, borderRadius: 10, background: '#faf7f2', border: '1px solid #ebe3d6' }}>
                  <strong>2. En el Webhook</strong>
                  <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>
                    El backend valida la firma criptográfica (`Paddle-Signature` o consulta oficial con `Access Token` / `x-signature` en Mercado Pago) y cruza el ID del precio/plan configurado acá para saber con exactitud si acredita 1 mes o 1 año.
                  </p>
                </div>
                <div style={{ padding: 14, borderRadius: 10, background: '#faf7f2', border: '1px solid #ebe3d6' }}>
                  <strong>3. Alta y Activación</strong>
                  <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>
                    Crea o renueva la cuenta en `tools_accounts`, registra la suscripción en `tools_subscriptions` y envía por email el enlace `?activate=...` para que el cliente elija su contraseña sin intervención manual.
                  </p>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* TAB 2: PADDLE SETTINGS */}
        {tab === 'paddle' && cfg && (
          <form onSubmit={(e) => handleSaveConfig(e)} style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line, #e5ddd3)', display: 'grid', gap: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.2rem' }}>🌍 Configuración de Paddle Billing v2 (Compras Internacionales)</h2>
                <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: 'var(--muted)' }}>
                  Vinculá tus precios en USD de Paddle con el modal de planes y el receptor de webhooks `/billing/webhook/paddle`.
                </p>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '0.9rem' }}>
                <input type="checkbox" checked={paddleEnabled} onChange={(e) => setPaddleEnabled(e.target.checked)} />
                Habilitar Paddle en el Checkout
              </label>
            </div>

            <div style={{ background: '#f8fafc', padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                Paso 1 — En tu panel de Paddle (Developer Tools → Notifications → New Destination), pegá esta URL y marcá `transaction.completed`, `subscription.activated`, `subscription.updated`, `subscription.past_due` y `subscription.canceled`:
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <code style={{ flex: 1, padding: '8px 10px', background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: '0.84rem' }}>
                  {cfg.webhook_urls.paddle}
                </code>
                <button type="button" className="btn btn--secondary" onClick={() => copyText('pdl-url-2', cfg.webhook_urls.paddle)}>
                  {copiedKey === 'pdl-url-2' ? '✓ Copiada' : 'Copiar URL'}
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>Entorno de Paddle</span>
                <select value={paddleEnv} onChange={(e) => setPaddleEnv(e.target.value as 'production' | 'sandbox')}>
                  <option value="production">Producción (Cobros reales — live_...)</option>
                  <option value="sandbox">Sandbox / Pruebas (test_...)</option>
                </select>
              </label>
              <label className="field">
                <span>Client-side Token (Paddle.js v2 Overlay — Recomendado)</span>
                <input
                  type="text"
                  placeholder="live_xxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  value={paddleClientToken}
                  onChange={(e) => setPaddleClientToken(e.target.value)}
                />
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>Price ID Plan Mensual (`pri_...`)</span>
                <input
                  type="text"
                  placeholder="pri_01h..."
                  value={paddleMonthlyPriceId}
                  onChange={(e) => setPaddleMonthlyPriceId(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>El webhook identificará automáticamente este ID como suscripción Mensual.</small>
              </label>
              <label className="field">
                <span>Price ID Plan Anual (`pri_...`)</span>
                <input
                  type="text"
                  placeholder="pri_01h..."
                  value={paddleYearlyPriceId}
                  onChange={(e) => setPaddleYearlyPriceId(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>El webhook identificará automáticamente este ID como suscripción Anual.</small>
              </label>
            </div>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
              <div style={{ fontSize: '0.86rem', fontWeight: 700, marginBottom: 8 }}>
                Alternativa opcional: Enlaces directos de pago (si no usás Overlay con Client Token)
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
                <label className="field">
                  <span>URL Checkout Mensual (Payment Link HTTPS)</span>
                  <input
                    type="url"
                    placeholder="https://pay.paddle.io/..."
                    value={paddleMonthlyUrl}
                    onChange={(e) => setPaddleMonthlyUrl(e.target.value)}
                  />
                </label>
                <label className="field">
                  <span>URL Checkout Anual (Payment Link HTTPS)</span>
                  <input
                    type="url"
                    placeholder="https://pay.paddle.io/..."
                    value={paddleYearlyUrl}
                    onChange={(e) => setPaddleYearlyUrl(e.target.value)}
                  />
                </label>
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>
                  Webhook Secret Key (`pdl_ntfset_...`){' '}
                  {cfg.settings.has_paddle_webhook_secret && (
                    <strong style={{ color: '#059669' }}>· Guardada ({cfg.settings.paddle_webhook_secret_masked})</strong>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={cfg.settings.has_paddle_webhook_secret ? 'Dejar vacío para conservar la actual' : 'Pegá acá tu clave secreta pdl_ntfset_...'}
                  value={paddleWebhookSecret}
                  onChange={(e) => setPaddleWebhookSecret(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>Se usa para verificar `Paddle-Signature` en cada notificación entrante.</small>
              </label>

              <label className="field">
                <span>
                  Paddle API Key (Opcional · `pdl_live_apikey_...`){' '}
                  {cfg.settings.has_paddle_api_key && (
                    <strong style={{ color: '#059669' }}>· Guardada ({cfg.settings.paddle_api_key_masked})</strong>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={cfg.settings.has_paddle_api_key ? 'Dejar vacío para conservar la actual' : 'Opcional: consulta email por customer_id'}
                  value={paddleApiKey}
                  onChange={(e) => setPaddleApiKey(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>Respaldo por si un enlace externo de Paddle no incluye `custom_data.tools_email`.</small>
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="submit" className="btn btn--primary" disabled={savingCfg}>
                {savingCfg ? 'Guardando…' : '💾 Guardar configuración de Paddle'}
              </button>
            </div>
          </form>
        )}

        {/* TAB 3: MERCADO PAGO SETTINGS */}
        {tab === 'mercadopago' && cfg && (
          <form onSubmit={(e) => handleSaveConfig(e)} style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line, #e5ddd3)', display: 'grid', gap: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.2rem' }}>🇦🇷 Configuración de Mercado Pago (Compras Nacionales)</h2>
                <p style={{ margin: '4px 0 0', fontSize: '0.86rem', color: 'var(--muted)' }}>
                  Pegá los links de tus planes de suscripción de Mercado Pago y el sistema vinculará automáticamente cada `preapproval_plan_id` con el webhook.
                </p>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '0.9rem' }}>
                <input type="checkbox" checked={mpEnabled} onChange={(e) => setMpEnabled(e.target.checked)} />
                Habilitar Mercado Pago en el Checkout
              </label>
            </div>

            <div style={{ background: '#f8fafc', padding: 14, borderRadius: 10, border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: 700, color: '#334155', marginBottom: 6 }}>
                Paso 1 — En Mercado Pago Developers (Tus integraciones → Webhooks → Modo Producción), pegá esta URL y activá los eventos de Pagos y Planes/Suscripciones:
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <code style={{ flex: 1, padding: '8px 10px', background: '#fff', border: '1px solid #cbd5e1', borderRadius: 6, fontSize: '0.84rem' }}>
                  {cfg.webhook_urls.mercadopago}
                </code>
                <button type="button" className="btn btn--secondary" onClick={() => copyText('mp-url-2', cfg.webhook_urls.mercadopago)}>
                  {copiedKey === 'mp-url-2' ? '✓ Copiada' : 'Copiar URL'}
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>Link de Checkout / Suscripción Mensual (Mercado Pago)</span>
                <input
                  type="url"
                  placeholder="https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=..."
                  value={mpMonthlyUrl}
                  onChange={(e) => {
                    const v = e.target.value;
                    setMpMonthlyUrl(v);
                    const extracted = extractMpPlanIdFromUrl(v);
                    if (extracted) setMpMonthlyPlanId(extracted);
                  }}
                />
                {detectedMpMonthlyId && (
                  <small style={{ color: '#059669', fontWeight: 600 }}>
                    ✓ ID de plan mensual detectado para el webhook: <code>{detectedMpMonthlyId}</code>
                  </small>
                )}
              </label>

              <label className="field">
                <span>Link de Checkout / Suscripción Anual (Mercado Pago)</span>
                <input
                  type="url"
                  placeholder="https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=..."
                  value={mpYearlyUrl}
                  onChange={(e) => {
                    const v = e.target.value;
                    setMpYearlyUrl(v);
                    const extracted = extractMpPlanIdFromUrl(v);
                    if (extracted) setMpYearlyPlanId(extracted);
                  }}
                />
                {detectedMpYearlyId && (
                  <small style={{ color: '#059669', fontWeight: 600 }}>
                    ✓ ID de plan anual detectado para el webhook: <code>{detectedMpYearlyId}</code>
                  </small>
                )}
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>ID Plan Mensual (`preapproval_plan_id` opcional si pegaste el link arriba)</span>
                <input
                  type="text"
                  placeholder="2c938084..."
                  value={mpMonthlyPlanId}
                  onChange={(e) => setMpMonthlyPlanId(e.target.value)}
                />
              </label>
              <label className="field">
                <span>ID Plan Anual (`preapproval_plan_id` opcional si pegaste el link arriba)</span>
                <input
                  type="text"
                  placeholder="2c938084..."
                  value={mpYearlyPlanId}
                  onChange={(e) => setMpYearlyPlanId(e.target.value)}
                />
              </label>
            </div>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>
                  Access Token de Producción (`APP_USR-...`){' '}
                  {cfg.settings.has_mercadopago_access_token && (
                    <strong style={{ color: '#059669' }}>· Guardado ({cfg.settings.mercadopago_access_token_masked})</strong>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={cfg.settings.has_mercadopago_access_token ? 'Dejar vacío para conservar el actual' : 'APP_USR-...'}
                  value={mpAccessToken}
                  onChange={(e) => setMpAccessToken(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>Indispensable para consultar en `api.mercadopago.com` el estado real del pago o suscripción cuando llega el webhook.</small>
              </label>

              <label className="field">
                <span>
                  Clave Secreta Webhook (`x-signature` · Opcional){' '}
                  {cfg.settings.has_mercadopago_webhook_secret && (
                    <strong style={{ color: '#059669' }}>· Guardada ({cfg.settings.mercadopago_webhook_secret_masked})</strong>
                  )}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  placeholder={cfg.settings.has_mercadopago_webhook_secret ? 'Dejar vacío para conservar la actual' : 'Clave secreta de Tus integraciones → Webhooks'}
                  value={mpWebhookSecret}
                  onChange={(e) => setMpWebhookSecret(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>Verifica la firma HMAC `x-signature` enviada por Mercado Pago.</small>
              </label>
            </div>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
              <div style={{ fontSize: '0.88rem', fontWeight: 700, marginBottom: 10 }}>
                URLs generales y soporte comercial
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
                <label className="field">
                  <span>URL pública de Pizzalog Tools (para links de activación)</span>
                  <input type="url" value={toolsPublicUrl} onChange={(e) => setToolsPublicUrl(e.target.value)} />
                </label>
                <label className="field">
                  <span>Teléfono WhatsApp Comercial</span>
                  <input type="text" value={whatsappPhone} onChange={(e) => setWhatsappPhone(e.target.value)} />
                </label>
                <label className="field">
                  <span>Email de Soporte</span>
                  <input type="email" value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} />
                </label>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="submit" className="btn btn--primary" disabled={savingCfg}>
                {savingCfg ? 'Guardando…' : '💾 Guardar configuración de Mercado Pago & Soporte'}
              </button>
            </div>
          </form>
        )}

        {/* TAB 4: TESTER & LIVE MONITOR */}
        {tab === 'tester' && (
          <div style={{ display: 'grid', gap: 18 }}>
            {/* Stats */}
            {overview && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                {[
                  { label: 'Cuentas Activas', val: `${overview.stats.active_accounts} / ${overview.stats.total_accounts}` },
                  { label: 'Suscripciones Paddle', val: overview.stats.paddle_active },
                  { label: 'Suscripciones Mercado Pago', val: overview.stats.mercadopago_active },
                  { label: 'Webhooks Procesados', val: overview.stats.webhook_events_total },
                ].map((s) => (
                  <div key={s.label} style={{ background: '#fff', padding: '14px 18px', borderRadius: 12, border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '0.78rem', color: 'var(--muted)', fontWeight: 700 }}>{s.label}</div>
                    <div style={{ fontSize: '1.55rem', fontWeight: 800, marginTop: 4 }}>{s.val}</div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 18 }}>
              {/* Simulador de Webhook */}
              <form onSubmit={handleRunSimulation} style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)', display: 'grid', gap: 12 }}>
                <h3 style={{ margin: 0, fontSize: '1.08rem' }}>🧪 Simulador de Vinculación Checkout ↔ Webhook</h3>
                <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--muted)' }}>
                  Comprobá cómo el servidor firma, interpreta el ID de precio/plan y da de alta al comprador antes de salir a cobrar en vivo.
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label className="field">
                    <span>Pasarela</span>
                    <select value={simProvider} onChange={(e) => setSimProvider(e.target.value as 'paddle' | 'mercadopago')}>
                      <option value="paddle">🌍 Paddle (Internacional)</option>
                      <option value="mercadopago">🇦🇷 Mercado Pago (Nacional)</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Ciclo del Checkout</span>
                    <select value={simPlan} onChange={(e) => setSimPlan(e.target.value as 'monthly' | 'yearly')}>
                      <option value="yearly">Plan Anual</option>
                      <option value="monthly">Plan Mensual</option>
                    </select>
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label className="field">
                    <span>Evento a simular</span>
                    <select value={simEventKind} onChange={(e) => setSimEventKind(e.target.value as 'purchase' | 'cancel')}>
                      <option value="purchase">Compra / Renovación aprobada</option>
                      <option value="cancel">Cancelación de suscripción</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Modo de prueba</span>
                    <select value={simMode} onChange={(e) => setSimMode(e.target.value as 'dry_run' | 'execute')}>
                      <option value="dry_run">Solo diagnóstico (no escribe en BD)</option>
                      <option value="execute">Crear/renovar cuenta de prueba real</option>
                    </select>
                  </label>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label className="field">
                    <span>Email comprador de prueba</span>
                    <input type="email" required value={simEmail} onChange={(e) => setSimEmail(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Nombre comercio</span>
                    <input type="text" required value={simName} onChange={(e) => setSimName(e.target.value)} />
                  </label>
                </div>

                <button type="submit" className="btn btn--primary" disabled={runningSim}>
                  {runningSim ? 'Probando vinculación…' : '▶ Probar vinculación ahora'}
                </button>

                {simResult && (
                  <div style={{ marginTop: 6, padding: 14, borderRadius: 10, background: '#f8fafc', border: '1px solid #cbd5e1', fontSize: '0.83rem', lineHeight: 1.6 }}>
                    <div><strong>Pasarela:</strong> {simResult.provider.toUpperCase()} ({simResult.resolved.event_type})</div>
                    <div>
                      <strong>Firma HMAC:</strong>{' '}
                      {simResult.signature_configured
                        ? (simResult.signature_verified ? '✅ Verificada con tu secreto guardado' : '❌ Falló verificación')
                        : '⚠️ Sin secreto configurado aún (prueba estructural OK)'}
                    </div>
                    <div><strong>Plan detectado:</strong> <code>{simResult.resolved.plan}</code> (vinculado vía <code>{simResult.resolved.matched_by}</code>)</div>
                    <div><strong>Acción resultante:</strong> <code>{simResult.resolved.action}</code> · Vencimiento: {simResult.resolved.period_end}</div>
                    {simResult.provisioned?.activation_link && (
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: '1px dashed #cbd5e1' }}>
                        <strong>Link de activación generado:</strong>
                        <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                          <code style={{ flex: 1, background: '#fff', padding: '5px 8px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                            {simResult.provisioned.activation_link}
                          </code>
                          <button type="button" className="btn btn--secondary" style={{ padding: '4px 10px', fontSize: '0.78rem' }} onClick={() => copyText('sim-act', simResult.provisioned!.activation_link!)}>
                            {copiedKey === 'sim-act' ? '✓' : 'Copiar'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </form>

              {/* Alta Manual por Transferencia */}
              <form onSubmit={handleManualAccount} style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)', display: 'grid', gap: 12, alignContent: 'start' }}>
                <h3 style={{ margin: 0, fontSize: '1.08rem' }}>⚡ Alta Manual Directa (Transferencia / Cortesía)</h3>
                <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--muted)' }}>
                  Habilitá una cuenta de Pizzalog Tools al instante si un cliente abonó por transferencia bancaria directa.
                </p>
                <label className="field">
                  <span>Email del cliente</span>
                  <input type="email" required value={manualEmail} onChange={(e) => setManualEmail(e.target.value)} placeholder="cliente@pizzeria.com" />
                </label>
                <label className="field">
                  <span>Nombre de la pizzería / cliente</span>
                  <input type="text" required value={manualName} onChange={(e) => setManualName(e.target.value)} placeholder="Pizzería San José" />
                </label>
                <label className="field">
                  <span>Contraseña inicial (mínimo 12 caracteres)</span>
                  <input type="text" required minLength={12} value={manualPassword} onChange={(e) => setManualPassword(e.target.value)} placeholder="TemporalSegura2026!" />
                </label>
                <button type="submit" className="btn btn--ocre" disabled={creatingManual}>
                  {creatingManual ? 'Activando…' : 'Activar cuenta manual'}
                </button>
              </form>
            </div>

            {generatedLink && (
              <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: 10, padding: '12px 16px', fontSize: '0.85rem' }}>
                <strong>Enlace de activación para {generatedLink.email}:</strong>{' '}
                <code style={{ wordBreak: 'break-all' }}>{generatedLink.url}</code>
              </div>
            )}

            {/* Cuentas y Suscripciones */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Cuentas & Suscripciones Vinculadas</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.84rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '2px solid var(--line)' }}>
                      <th style={{ padding: '8px 6px' }}>Cliente</th>
                      <th style={{ padding: '8px 6px' }}>Pasarela / Plan</th>
                      <th style={{ padding: '8px 6px' }}>Estado</th>
                      <th style={{ padding: '8px 6px' }}>Vencimiento</th>
                      <th style={{ padding: '8px 6px' }}>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.accounts ?? []).map((acc) => (
                      <tr key={`${acc.account_id}-${acc.provider_subscription_id || 'm'}`} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '9px 6px' }}>
                          <strong>{acc.email}</strong>
                          <div style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>{acc.name}</div>
                        </td>
                        <td style={{ padding: '9px 6px' }}>
                          <span style={{ textTransform: 'uppercase', fontWeight: 700, fontSize: '0.75rem' }}>{acc.provider}</span>
                          {acc.plan ? ` · ${acc.plan === 'yearly' ? 'Anual' : 'Mensual'}` : ''}
                        </td>
                        <td style={{ padding: '9px 6px' }}>
                          {acc.is_active ? '🟢 Activa' : '🔴 Inactiva'}
                          {!acc.has_password && ' · Pendiente contraseña'}
                        </td>
                        <td style={{ padding: '9px 6px' }}>{acc.expires_at || 'Sin vencimiento'}</td>
                        <td style={{ padding: '9px 6px', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn--secondary"
                            style={{ padding: '4px 8px', fontSize: '0.76rem' }}
                            onClick={() => handleGenerateActivation(acc.account_id, false)}
                          >
                            🔗 Copiar link activación
                          </button>
                          <button
                            type="button"
                            className="btn btn--secondary"
                            style={{ padding: '4px 8px', fontSize: '0.76rem' }}
                            onClick={() => handleGenerateActivation(acc.account_id, true)}
                          >
                            ✉️ Enviar email
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(!overview || overview.accounts.length === 0) && (
                      <tr>
                        <td colSpan={5} style={{ padding: 14, color: 'var(--muted)', textAlign: 'center' }}>
                          Todavía no hay suscripciones registradas.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Últimos Webhooks */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Últimos Webhooks Recibidos</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '2px solid var(--line)' }}>
                      <th style={{ padding: '8px 6px' }}>Fecha</th>
                      <th style={{ padding: '8px 6px' }}>Pasarela</th>
                      <th style={{ padding: '8px 6px' }}>Evento</th>
                      <th style={{ padding: '8px 6px' }}>Email / Plan detectado</th>
                      <th style={{ padding: '8px 6px' }}>Event ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.events ?? []).map((ev) => (
                      <tr key={ev.id} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '8px 6px' }}>{ev.processed_at}</td>
                        <td style={{ padding: '8px 6px', fontWeight: 700, textTransform: 'uppercase' }}>{ev.provider}</td>
                        <td style={{ padding: '8px 6px' }}><code>{ev.event_type}</code></td>
                        <td style={{ padding: '8px 6px' }}>
                          {ev.summary_email || '—'}
                          {ev.summary_plan ? ` (${ev.summary_plan})` : ''}
                        </td>
                        <td style={{ padding: '8px 6px', fontFamily: 'monospace', fontSize: '0.76rem' }}>{ev.event_id}</td>
                      </tr>
                    ))}
                    {(!overview || overview.events.length === 0) && (
                      <tr>
                        <td colSpan={5} style={{ padding: 14, color: 'var(--muted)', textAlign: 'center' }}>
                          Aún no ingresaron eventos de webhook.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
