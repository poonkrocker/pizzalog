import React, { useEffect, useState, type FormEvent } from 'react';
import { parseToolsJsonResponse, toolsFetch } from './ToolsAuthGate';

const ADMIN_TOKEN_KEY = 'pizzalog_tools_admin_token';

interface BillingConfigResponse {
  environment: 'staging' | 'production';
  environment_badge: string;
  paddle_target_environment: 'sandbox' | 'production';
  schema_status?: {
    ready: boolean;
    missing: string[];
  };
  webhook_urls: {
    paddle: string;
    mercadopago: string;
  };
  recommended_events: {
    paddle: string[];
    mercadopago: string[];
  };
  settings: {
    paddle_enabled: boolean;
    paddle_client_token: string;
    paddle_monthly_price_id: string;
    paddle_monthly_price_usd: string;
    paddle_external_validated_at: string | null;

    mercadopago_enabled: boolean;
    mercadopago_monthly_url: string;
    mercadopago_monthly_plan_id: string;
    mercadopago_monthly_price_ars: string;
    mercadopago_external_validated_at: string | null;

    tools_public_url: string;
    whatsapp_phone: string;
    support_email: string;
  };
  server_secrets_status: {
    paddle_api_key_configured: boolean;
    paddle_webhook_secret_configured: boolean;
    paddle_secret_env_valid: boolean;
    paddle_secret_env_error: string | null;
    mp_access_token_configured: boolean;
    mp_webhook_secret_configured: boolean;
    mp_secret_env_valid: boolean;
    mp_secret_env_error: string | null;
  };
  checklist: {
    paddle_token_valid: boolean;
    paddle_price_valid: boolean;
    paddle_secrets_configured: boolean;
    paddle_config_loaded: boolean;
    paddle_external_validated: boolean;
    paddle_checkout_ready: boolean;

    mercadopago_url_valid: boolean;
    mercadopago_price_valid: boolean;
    mercadopago_secrets_configured: boolean;
    mercadopago_config_loaded: boolean;
    mercadopago_external_validated: boolean;
    mercadopago_checkout_ready: boolean;
  };
}

interface BillingOverviewResponse {
  environment: 'staging' | 'production';
  stats: {
    total_accounts: number;
    active_accounts: number;
    paddle_active: number;
    mercadopago_active: number;
    webhook_events_total: number;
    needs_review_count: number;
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
    provider_price_or_plan_id: string | null;
    plan: string | null;
    sub_status: string | null;
    current_period_end: string | null;
    grace_until: string | null;
  }>;
  events: Array<{
    id: number;
    provider: string;
    event_id: string;
    event_type: string;
    occurred_at: string | null;
    processing_status: string;
    status_reason: string | null;
    processed_at: string;
  }>;
}

interface WebhookSimResult {
  environment: 'staging' | 'production';
  provider: 'paddle' | 'mercadopago';
  mode: 'dry_run' | 'execute';
  signature_configured: boolean;
  signature_verified: boolean;
  access_token_configured?: boolean;
  configured_price_or_plan_id: string | null;
  status: string;
  provisioned?: {
    account_id: number;
    environment: string;
  } | null;
}

function extractMpPlanIdFromUrl(input: string): string {
  const m = input.trim().match(/[?&]preapproval_plan_id=([a-zA-Z0-9_-]{8,64})/);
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
  const [reconciling, setReconciling] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>('');

  // Campos públicos no secretos por entorno
  const [paddleEnabled, setPaddleEnabled] = useState(false);
  const [paddleClientToken, setPaddleClientToken] = useState('');
  const [paddleMonthlyPriceId, setPaddleMonthlyPriceId] = useState('');

  const [mpEnabled, setMpEnabled] = useState(false);
  const [mpMonthlyUrl, setMpMonthlyUrl] = useState('');
  const [mpMonthlyPlanId, setMpMonthlyPlanId] = useState('');
  const [mpMonthlyPriceArs, setMpMonthlyPriceArs] = useState('');

  const [toolsPublicUrl, setToolsPublicUrl] = useState('');
  const [whatsappPhone, setWhatsappPhone] = useState('5491100000000');
  const [supportEmail, setSupportEmail] = useState('soporte@pizzalog.net');

  // Diagnóstico / Simulador
  const [simProvider, setSimProvider] = useState<'paddle' | 'mercadopago'>('paddle');
  const [simEventKind, setSimEventKind] = useState<'purchase' | 'cancel'>('purchase');
  const [simMode, setSimMode] = useState<'dry_run' | 'execute'>('dry_run');
  const [simEmail, setSimEmail] = useState('prueba.staging@example.test');
  const [simName, setSimName] = useState('Pizzería Prueba Staging');
  const [runningSim, setRunningSim] = useState(false);
  const [simResult, setSimResult] = useState<WebhookSimResult | null>(null);

  // Alta manual
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualPassword, setManualPassword] = useState('');
  const [creatingManual, setCreatingManual] = useState(false);

  const hydrateForm = (data: BillingConfigResponse) => {
    setCfg(data);
    const s = data.settings;
    setPaddleEnabled(s.paddle_enabled);
    setPaddleClientToken(s.paddle_client_token);
    setPaddleMonthlyPriceId(s.paddle_monthly_price_id);

    setMpEnabled(s.mercadopago_enabled);
    setMpMonthlyUrl(s.mercadopago_monthly_url);
    setMpMonthlyPlanId(s.mercadopago_monthly_plan_id);
    setMpMonthlyPriceArs(s.mercadopago_monthly_price_ars);

    setToolsPublicUrl(s.tools_public_url);
    setWhatsappPhone(s.whatsapp_phone);
    setSupportEmail(s.support_email);

    if (data.environment === 'production') {
      setSimMode('dry_run');
    }
  };

  const [migratingSchema, setMigratingSchema] = useState(false);

  const loadAll = async (tokenToUse: string) => {
    setLoadingData(true);
    try {
      const [cfgRes, ovRes] = await Promise.allSettled([
        adminApi<BillingConfigResponse>('/tools/admin/billing/config', tokenToUse),
        adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', tokenToUse),
      ]);
      if (cfgRes.status === 'fulfilled') {
        hydrateForm(cfgRes.value);
      }
      if (ovRes.status === 'fulfilled') {
        setOverview(ovRes.value);
      }
      if (cfgRes.status === 'rejected' || ovRes.status === 'rejected') {
        const firstErr = cfgRes.status === 'rejected' ? cfgRes.reason : (ovRes.status === 'rejected' ? ovRes.reason : null);
        setBanner({ kind: 'err', text: firstErr instanceof Error ? firstErr.message : 'No se pudo cargar parte de la consola de pagos' });
      } else {
        setBanner(null);
      }
    } finally {
      setLoadingData(false);
    }
  };

  const handleRunMigration = async () => {
    if (!adminToken) return;
    setMigratingSchema(true);
    setBanner(null);
    try {
      const res = await adminApi<{ migrated: boolean; applied: string[]; config: BillingConfigResponse }>(
        '/tools/admin/billing/migrate',
        adminToken,
        { method: 'POST', body: JSON.stringify({}) }
      );
      hydrateForm(res.config);
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
      setBanner({
        kind: 'ok',
        text: `Migración 037 aplicada correctamente (${res.applied.length} ajuste(s) ejecutado(s)). El esquema ya está listo.`,
      });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo ejecutar la Migración 037' });
    } finally {
      setMigratingSchema(false);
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
          throw new Error('Tu usuario no tiene rol admin.');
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
        throw new Error('Esta consola requiere rol admin.');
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

  const handleSaveConfig = async (e: FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setSavingCfg(true);
    setBanner(null);
    try {
      const updated = await adminApi<BillingConfigResponse>('/tools/admin/billing/config', adminToken, {
        method: 'POST',
        body: JSON.stringify({
          paddle_enabled: paddleEnabled,
          paddle_client_token: paddleClientToken,
          paddle_monthly_price_id: paddleMonthlyPriceId,
          mercadopago_enabled: mpEnabled,
          mercadopago_monthly_url: mpMonthlyUrl,
          mercadopago_monthly_plan_id: mpMonthlyPlanId,
          mercadopago_monthly_price_ars: mpMonthlyPriceArs,
          tools_public_url: toolsPublicUrl,
          whatsapp_phone: whatsappPhone,
          support_email: supportEmail,
        }),
      });
      hydrateForm(updated);
      setBanner({ kind: 'ok', text: `Configuración pública del entorno ${updated.environment.toUpperCase()} guardada correctamente.` });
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
          event_kind: simEventKind,
          mode: cfg?.environment === 'production' ? 'dry_run' : simMode,
          email: simEmail,
          name: simName,
        }),
      });
      setSimResult(res);
      if (simMode === 'execute' && cfg?.environment === 'staging') {
        const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
        setOverview(ov);
      }
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Falló el diagnóstico de webhook' });
    } finally {
      setRunningSim(false);
    }
  };

  const handleReconcile = async () => {
    if (!adminToken) return;
    setReconciling(true);
    setBanner(null);
    try {
      const res = await adminApi<{ checked: number; updated: number; errors: number }>('/tools/admin/billing/reconcile', adminToken, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setBanner({
        kind: 'ok',
        text: `Reconciliación completada: ${res.checked} suscripciones verificadas, ${res.updated} actualizadas, ${res.errors} errores.`,
      });
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Falló la reconciliación' });
    } finally {
      setReconciling(false);
    }
  };

  const handleResendActivationEmail = async (accountId: number) => {
    if (!adminToken) return;
    try {
      const res = await adminApi<{ email: string; email_sent: boolean }>(
        '/tools/admin/billing/resend-activation',
        adminToken,
        {
          method: 'POST',
          body: JSON.stringify({ account_id: accountId }),
        }
      );
      setBanner({
        kind: res.email_sent ? 'ok' : 'err',
        text: res.email_sent
          ? `Email de activación enviado correctamente a ${res.email}.`
          : `Se regeneró el token de activación para ${res.email}, pero el servidor SMTP no pudo despachar el correo.`,
      });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo reenviar el email de activación' });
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
        }),
      });
      setManualEmail('');
      setManualName('');
      setManualPassword('');
      setBanner({ kind: 'ok', text: 'Cuenta manual activada en este entorno.' });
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
          <p>Ingresá con tu cuenta administradora para gestionar el plan mensual de Paddle (USD 18.99) y Mercado Pago (ARS).</p>
          <label className="field">
            <span>Usuario o Email Administrador</span>
            <input type="text" autoComplete="username" required value={loginUser} onChange={(e) => setLoginUser(e.target.value)} />
          </label>
          <label className="field">
            <span>Contraseña</span>
            <input type="password" autoComplete="current-password" required value={loginPassword} onChange={(e) => setLoginPassword(e.target.value)} />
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

  const isStaging = cfg?.environment === 'staging';
  const detectedMpMonthlyId = mpMonthlyPlanId || extractMpPlanIdFromUrl(mpMonthlyUrl);

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #f6f3ee)', color: 'var(--ink, #1f1a17)', padding: '20px 16px 56px' }}>
      <div style={{ maxWidth: 1140, margin: '0 auto' }}>
        {/* P0.1.5: Insignia superior grande e inequívoca del entorno resuelto por el servidor */}
        {cfg && (
          <div
            role="status"
            style={{
              marginBottom: 14,
              padding: '12px 18px',
              borderRadius: 12,
              fontWeight: 800,
              fontSize: '0.96rem',
              letterSpacing: '0.04em',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 10,
              background: isStaging ? '#1e3a8a' : '#7f1d1d',
              color: '#fff',
              border: `2px solid ${isStaging ? '#60a5fa' : '#f87171'}`,
            }}
          >
            <span>
              {isStaging ? '🧪 ENTORNO SERVIDOR: STAGING / PRUEBAS (SANDBOX)' : '🛡️ ENTORNO SERVIDOR: PRODUCCIÓN / COBROS REALES'}
            </span>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, opacity: 0.92 }}>
              {isStaging
                ? 'Las compras acá solo crean cuentas environment=staging · Prohibido usar claves live_'
                : 'Las compras acá operan dinero real y cuentas environment=production · Prohibido usar claves test_'}
            </span>
          </div>
        )}

        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18, padding: '18px 22px', background: '#fff', borderRadius: 14, border: '1px solid var(--line, #e5ddd3)' }}>
          <div>
            <div style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--brand, #b93829)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Pizzalog Tools Monthly · Panel de Administración de Pagos
            </div>
            <h1 style={{ margin: '4px 0 0', fontSize: '1.4rem' }}>
              Paddle (USD 18.99/mes) & Mercado Pago (ARS/mes)
            </h1>
            <div style={{ fontSize: '0.83rem', color: 'var(--muted, #6d6259)', marginTop: 2 }}>
              Administrador: <strong>{adminName}</strong> · Entorno controlado por servidor (no editable por navegador)
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--secondary" onClick={() => adminToken && loadAll(adminToken)} disabled={loadingData}>
              {loadingData ? 'Actualizando…' : '↻ Refrescar'}
            </button>
            <button type="button" className="btn btn--secondary" onClick={onExit}>
              Ir a Pizzalog Tools
            </button>
            <button type="button" className="btn btn--secondary" onClick={handleLogoutAdmin}>
              Cerrar sesión admin
            </button>
          </div>
        </header>

        {/* Aviso y botón explícito de Migración 037 cuando faltan tablas/columnas en el servidor */}
        {cfg && cfg.schema_status && !cfg.schema_status.ready && (
          <div style={{ marginBottom: 16, padding: '16px 20px', borderRadius: 12, background: '#fffbeb', border: '2px solid #d97706', color: '#78350f', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <div style={{ fontWeight: 800, fontSize: '0.96rem', marginBottom: 4 }}>
                🗄️ Actualización de base de datos pendiente (Migración 037)
              </div>
              <div style={{ fontSize: '0.83rem', lineHeight: 1.5 }}>
                Por seguridad, la API ya no ejecuta <code>CREATE/ALTER TABLE</code> automáticamente durante peticiones públicas. Aplicá la migración explícita idempotente acá para habilitar las tablas y columnas de pagos:
                <div style={{ marginTop: 4, fontFamily: 'monospace', fontSize: '0.75rem' }}>
                  Pendiente: {cfg.schema_status.missing.slice(0, 6).join(', ')}{cfg.schema_status.missing.length > 6 ? '…' : ''}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleRunMigration}
              disabled={migratingSchema}
              style={{ padding: '10px 16px', fontWeight: 700 }}
            >
              {migratingSchema ? 'Ejecutando migración…' : '⚡ Aplicar Migración 037 ahora'}
            </button>
          </div>
        )}

        {/* Alerta P0.4.6 si existen eventos en needs_review */}
        {overview && overview.stats.needs_review_count > 0 && (
          <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 10, background: '#fffbeb', border: '2px solid #f59e0b', color: '#92400e', fontWeight: 700, fontSize: '0.88rem' }}>
            ⚠️ Atención: hay {overview.stats.needs_review_count} evento(s) de webhook en estado <code>needs_review</code> (identidad no verificable o suscripción huérfana). Revisalos en la pestaña 4.
          </div>
        )}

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

        <nav style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
          {[
            { id: 'guide', label: '🔗 1. Estado & Secretos del Servidor' },
            { id: 'paddle', label: '🌍 2. Paddle Monthly (USD 18.99)' },
            { id: 'mercadopago', label: '🇦🇷 3. Mercado Pago Mensual (ARS)' },
            { id: 'tester', label: '🧪 4. Diagnóstico, Reconciliación & Eventos' },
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

        {/* TAB 1: ESTADO, DIFERENCIACIÓN CONFIG CARGADA vs VALIDACIÓN EXTERNA Y SECRETOS PRIVADOS */}
        {tab === 'guide' && cfg && (
          <div style={{ display: 'grid', gap: 18 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))', gap: 18 }}>
              {/* Tarjeta Paddle */}
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: `2px solid ${cfg.checklist.paddle_checkout_ready ? '#10b981' : '#cbd5e1'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <h3 style={{ margin: 0, fontSize: '1.1rem' }}>🌍 Paddle Monthly (USD {cfg.settings.paddle_monthly_price_usd})</h3>
                  <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: '0.74rem', fontWeight: 800, background: cfg.checklist.paddle_checkout_ready ? '#d1fae5' : '#f1f5f9', color: cfg.checklist.paddle_checkout_ready ? '#065f46' : '#475569' }}>
                    {cfg.checklist.paddle_checkout_ready ? 'CHECKOUT PÚBLICO ACTIVO' : 'OCULTO AL PÚBLICO (PRÓXIMAMENTE)'}
                  </span>
                </div>

                {/* P0.5.5: Diferenciar explícitamente Configuración cargada vs Validación externa completada */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12, fontSize: '0.8rem' }}>
                  <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.paddle_config_loaded ? '#ecfdf5' : '#fef2f2', border: '1px solid #e2e8f0' }}>
                    <strong>Configuración cargada:</strong><br />
                    {cfg.checklist.paddle_config_loaded ? '✅ Completa' : '⚠️ Incompleta'}
                  </div>
                  <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.paddle_external_validated ? '#ecfdf5' : '#fffbeb', border: '1px solid #e2e8f0' }}>
                    <strong>Validación externa real:</strong><br />
                    {cfg.checklist.paddle_external_validated ? `✅ ${cfg.settings.paddle_external_validated_at}` : '⏳ Pendiente webhook real'}
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                    URL DE WEBHOOK ({cfg.paddle_target_environment.toUpperCase()}):
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <code style={{ flex: 1, fontSize: '0.8rem', background: '#fff', padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                      {cfg.webhook_urls.paddle}
                    </code>
                    <button type="button" className="btn btn--primary" style={{ padding: '6px 10px', fontSize: '0.78rem' }} onClick={() => copyText('wh-pdl', cfg.webhook_urls.paddle)}>
                      {copiedKey === 'wh-pdl' ? '✓' : 'Copiar'}
                    </button>
                  </div>
                </div>

                <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.83rem', lineHeight: 1.7 }}>
                  <li>{cfg.checklist.paddle_token_valid ? '✅' : '❌'} Client Token ({isStaging ? 'test_...' : 'live_...'})</li>
                  <li>{cfg.checklist.paddle_price_valid ? '✅' : '❌'} Price ID mensual (<code>pri_...</code>)</li>
                  <li>{cfg.server_secrets_status.paddle_api_key_configured ? '✅' : '❌'} Secreto servidor <code>PADDLE_API_KEY</code></li>
                  <li>{cfg.server_secrets_status.paddle_webhook_secret_configured ? '✅' : '❌'} Secreto servidor <code>PADDLE_WEBHOOK_SECRET</code></li>
                  {!cfg.server_secrets_status.paddle_secret_env_valid && (
                    <li style={{ color: '#b91c1c', fontWeight: 700 }}>⛔ {cfg.server_secrets_status.paddle_secret_env_error}</li>
                  )}
                </ul>
              </section>

              {/* Tarjeta Mercado Pago */}
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: `2px solid ${cfg.checklist.mercadopago_checkout_ready ? '#10b981' : '#cbd5e1'}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                  <h3 style={{ margin: 0, fontSize: '1.1rem' }}>🇦🇷 Mercado Pago Mensual (ARS)</h3>
                  <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: '0.74rem', fontWeight: 800, background: cfg.checklist.mercadopago_checkout_ready ? '#d1fae5' : '#f1f5f9', color: cfg.checklist.mercadopago_checkout_ready ? '#065f46' : '#475569' }}>
                    {cfg.checklist.mercadopago_checkout_ready ? 'CHECKOUT PÚBLICO ACTIVO' : 'OCULTO AL PÚBLICO (PRÓXIMAMENTE)'}
                  </span>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12, fontSize: '0.8rem' }}>
                  <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.mercadopago_config_loaded ? '#ecfdf5' : '#fef2f2', border: '1px solid #e2e8f0' }}>
                    <strong>Configuración cargada:</strong><br />
                    {cfg.checklist.mercadopago_config_loaded ? '✅ Completa' : '⚠️ Incompleta'}
                  </div>
                  <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.mercadopago_external_validated ? '#ecfdf5' : '#fffbeb', border: '1px solid #e2e8f0' }}>
                    <strong>Validación externa real:</strong><br />
                    {cfg.checklist.mercadopago_external_validated ? `✅ ${cfg.settings.mercadopago_external_validated_at}` : '⏳ Pendiente webhook real'}
                  </div>
                </div>

                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                  <div style={{ fontSize: '0.75rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                    URL DE WEBHOOK MERCADO PAGO:
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <code style={{ flex: 1, fontSize: '0.8rem', background: '#fff', padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                      {cfg.webhook_urls.mercadopago}
                    </code>
                    <button type="button" className="btn btn--primary" style={{ padding: '6px 10px', fontSize: '0.78rem' }} onClick={() => copyText('wh-mp', cfg.webhook_urls.mercadopago)}>
                      {copiedKey === 'wh-mp' ? '✓' : 'Copiar'}
                    </button>
                  </div>
                </div>

                <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.83rem', lineHeight: 1.7 }}>
                  <li>{cfg.checklist.mercadopago_url_valid ? '✅' : '❌'} URL y <code>preapproval_plan_id</code> mensual válidos</li>
                  <li>{cfg.checklist.mercadopago_price_valid ? '✅' : '❌'} Precio fijo mensual en ARS definido</li>
                  <li>{cfg.server_secrets_status.mp_access_token_configured ? '✅' : '❌'} Secreto servidor <code>MP_ACCESS_TOKEN</code></li>
                  <li>{cfg.server_secrets_status.mp_webhook_secret_configured ? '✅' : '❌'} Secreto servidor <code>MP_WEBHOOK_SECRET</code></li>
                  {!cfg.server_secrets_status.mp_secret_env_valid && (
                    <li style={{ color: '#b91c1c', fontWeight: 700 }}>⛔ {cfg.server_secrets_status.mp_secret_env_error}</li>
                  )}
                </ul>
              </section>
            </div>

            {/* P1: Gestión privada de secretos y procedimiento de rotación */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <h3 style={{ margin: '0 0 8px', fontSize: '1.02rem' }}>🔐 Secretos Privados del Servidor y Procedimiento de Rotación</h3>
              <p style={{ margin: '0 0 10px', fontSize: '0.84rem', color: 'var(--muted)', lineHeight: 1.55 }}>
                Por seguridad de producción, este panel jamás recibe, muestra ni sobrescribe secretos privados desde el navegador. Las claves <code>PADDLE_API_KEY</code>, <code>PADDLE_WEBHOOK_SECRET</code>, <code>MP_ACCESS_TOKEN</code> y <code>MP_WEBHOOK_SECRET</code> se definen únicamente en las variables de entorno privadas del hosting o en <code>backend/config/config.local.php</code> de cada instalación.
              </p>
              <div style={{ fontSize: '0.83rem', background: '#f8fafc', padding: '12px 14px', borderRadius: 10, border: '1px solid #e2e8f0' }}>
                <strong>Rotación sin caída de servicio:</strong> 1) Generá el nuevo secreto en Paddle / Mercado Pago y actualizá <code>config.local.php</code> en el servidor → 2) Verificá firma en verde desde la pestaña Diagnóstico y enviá una notificación real desde el proveedor → 3) Revocá la clave anterior en el proveedor.
              </div>
            </section>
          </div>
        )}

        {/* TAB 2: PADDLE MONTHLY */}
        {tab === 'paddle' && cfg && (
          <form onSubmit={handleSaveConfig} style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.18rem' }}>🌍 Paddle Billing v2 — Pizzalog Tools Monthly (USD {cfg.settings.paddle_monthly_price_usd}/mes)</h2>
                <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: 'var(--muted)' }}>
                  Entorno exigido por este servidor: <strong>{isStaging ? 'Paddle Sandbox (test_...)' : 'Paddle Live (live_...)'}</strong>. Eventos aceptados: <code>{cfg.recommended_events.paddle.join(', ')}</code>.
                </p>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '0.9rem' }}>
                <input type="checkbox" checked={paddleEnabled} onChange={(e) => setPaddleEnabled(e.target.checked)} />
                Publicar botón de Paddle si checkout_ready es verdadero
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>Client-side Token ({isStaging ? 'debe iniciar con test_' : 'debe iniciar con live_'})</span>
                <input
                  type="text"
                  placeholder={isStaging ? 'test_xxxxxxxxxxxxxxxxxxxxxx' : 'live_xxxxxxxxxxxxxxxxxxxxxx'}
                  value={paddleClientToken}
                  onChange={(e) => setPaddleClientToken(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Price ID Mensual Único (`pri_...` · USD 18.99/mes)</span>
                <input
                  type="text"
                  placeholder="pri_01..."
                  value={paddleMonthlyPriceId}
                  onChange={(e) => setPaddleMonthlyPriceId(e.target.value)}
                />
                <small style={{ color: 'var(--muted)' }}>Cualquier webhook con otro Price ID será ignorado y auditado como <code>ignored_unrecognized_price</code>.</small>
              </label>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn btn--primary" disabled={savingCfg}>
                {savingCfg ? 'Guardando…' : '💾 Guardar parámetros públicos de Paddle'}
              </button>
            </div>
          </form>
        )}

        {/* TAB 3: MERCADO PAGO MONTHLY */}
        {tab === 'mercadopago' && cfg && (
          <form onSubmit={handleSaveConfig} style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.18rem' }}>🇦🇷 Mercado Pago — Plan Mensual en ARS</h2>
                <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: 'var(--muted)' }}>
                  Eventos a activar en Mercado Pago: <code>{cfg.recommended_events.mercadopago.join(', ')}</code>.
                </p>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, fontSize: '0.9rem' }}>
                <input type="checkbox" checked={mpEnabled} onChange={(e) => setMpEnabled(e.target.checked)} />
                Publicar botón de Mercado Pago si checkout_ready es verdadero
              </label>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>URL de Suscripción Mensual Mercado Pago (HTTPS)</span>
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
                    ✓ Plan ID mensual permitido en webhook: <code>{detectedMpMonthlyId}</code>
                  </small>
                )}
              </label>

              <label className="field">
                <span>ID Plan Mensual (`preapproval_plan_id` exacto)</span>
                <input
                  type="text"
                  placeholder="2c938084..."
                  value={mpMonthlyPlanId}
                  onChange={(e) => setMpMonthlyPlanId(e.target.value)}
                />
              </label>

              <label className="field">
                <span>Precio Mensual Fijo en ARS (mostrado en el checkout argentino)</span>
                <input
                  type="number"
                  min="1"
                  step="1"
                  placeholder="Ej: 22900"
                  value={mpMonthlyPriceArs}
                  onChange={(e) => setMpMonthlyPriceArs(e.target.value)}
                />
              </label>
            </div>

            <div style={{ borderTop: '1px solid var(--line)', paddingTop: 14, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
              <label className="field">
                <span>URL pública de Tools ({isStaging ? 'staging' : 'producción'})</span>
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

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="submit" className="btn btn--primary" disabled={savingCfg}>
                {savingCfg ? 'Guardando…' : '💾 Guardar parámetros de Mercado Pago & Soporte'}
              </button>
            </div>
          </form>
        )}

        {/* TAB 4: SIMULADOR SEGURO, RECONCILIACIÓN Y AUDITORÍA DE EVENTOS */}
        {tab === 'tester' && (
          <div style={{ display: 'grid', gap: 18 }}>
            {overview && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
                {[
                  { label: `Cuentas (${overview.environment})`, val: `${overview.stats.active_accounts} / ${overview.stats.total_accounts}` },
                  { label: 'Paddle Activas', val: overview.stats.paddle_active },
                  { label: 'Mercado Pago Activas', val: overview.stats.mercadopago_active },
                  { label: 'Eventos Webhook', val: overview.stats.webhook_events_total },
                  { label: 'En Revisión (needs_review)', val: overview.stats.needs_review_count },
                ].map((s) => (
                  <div key={s.label} style={{ background: '#fff', padding: '14px 16px', borderRadius: 12, border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '0.76rem', color: 'var(--muted)', fontWeight: 700 }}>{s.label}</div>
                    <div style={{ fontSize: '1.45rem', fontWeight: 800, marginTop: 4 }}>{s.val}</div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 18 }}>
              <form onSubmit={handleRunSimulation} style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)', display: 'grid', gap: 12 }}>
                <h3 style={{ margin: 0, fontSize: '1.06rem' }}>🧪 Diagnóstico Interno de Firmas y Price/Plan ID</h3>
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--muted)' }}>
                  Verifica que los secretos del servidor firmen correctamente y que el Price ID / Plan ID mensual esté configurado.{' '}
                  {!isStaging && <strong>En PRODUCCIÓN solo ejecuta diagnóstico sin crear cuentas.</strong>}
                </p>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label className="field">
                    <span>Pasarela</span>
                    <select value={simProvider} onChange={(e) => setSimProvider(e.target.value as 'paddle' | 'mercadopago')}>
                      <option value="paddle">🌍 Paddle Monthly</option>
                      <option value="mercadopago">🇦🇷 Mercado Pago Mensual</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Evento</span>
                    <select value={simEventKind} onChange={(e) => setSimEventKind(e.target.value as 'purchase' | 'cancel')}>
                      <option value="purchase">Alta / Renovación</option>
                      <option value="cancel">Cancelación</option>
                    </select>
                  </label>
                </div>

                {isStaging && (
                  <label className="field">
                    <span>Modo (solo habilitado en Staging)</span>
                    <select value={simMode} onChange={(e) => setSimMode(e.target.value as 'dry_run' | 'execute')}>
                      <option value="dry_run">Solo diagnóstico (dry_run)</option>
                      <option value="execute">Crear cuenta de prueba en staging</option>
                    </select>
                  </label>
                )}

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <label className="field">
                    <span>Email de prueba</span>
                    <input type="email" required value={simEmail} onChange={(e) => setSimEmail(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Nombre comercio</span>
                    <input type="text" required value={simName} onChange={(e) => setSimName(e.target.value)} />
                  </label>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn--primary" disabled={runningSim}>
                    {runningSim ? 'Verificando…' : '▶ Ejecutar diagnóstico'}
                  </button>
                  <button type="button" className="btn btn--secondary" onClick={handleReconcile} disabled={reconciling}>
                    {reconciling ? 'Reconciliando…' : '🔄 Reconciliar suscripciones con APIs'}
                  </button>
                </div>

                {simResult && (
                  <div style={{ marginTop: 6, padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px solid #cbd5e1', fontSize: '0.82rem', lineHeight: 1.6 }}>
                    <div><strong>Entorno:</strong> <code>{simResult.environment}</code> · <strong>Proveedor:</strong> {simResult.provider.toUpperCase()}</div>
                    <div><strong>Firma HMAC servidor:</strong> {simResult.signature_verified ? '✅ Verificada' : '❌ Falta secreto o firma inválida'}</div>
                    <div><strong>ID mensual configurado:</strong> <code>{simResult.configured_price_or_plan_id || 'SIN CONFIGURAR'}</code></div>
                    <div><strong>Resultado:</strong> <code>{simResult.status}</code></div>
                  </div>
                )}
              </form>

              <form onSubmit={handleManualAccount} style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)', display: 'grid', gap: 12, alignContent: 'start' }}>
                <h3 style={{ margin: 0, fontSize: '1.06rem' }}>⚡ Alta Manual en {cfg?.environment.toUpperCase()}</h3>
                <p style={{ margin: 0, fontSize: '0.82rem', color: 'var(--muted)' }}>
                  Crea una cuenta confinada estrictamente al entorno <code>{cfg?.environment}</code>.
                </p>
                <label className="field">
                  <span>Email del cliente</span>
                  <input type="email" required value={manualEmail} onChange={(e) => setManualEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span>Nombre de la pizzería</span>
                  <input type="text" required value={manualName} onChange={(e) => setManualName(e.target.value)} />
                </label>
                <label className="field">
                  <span>Contraseña inicial (mínimo 12 caracteres)</span>
                  <input type="password" required minLength={12} value={manualPassword} onChange={(e) => setManualPassword(e.target.value)} />
                </label>
                <button type="submit" className="btn btn--ocre" disabled={creatingManual}>
                  {creatingManual ? 'Activando…' : 'Activar cuenta manual'}
                </button>
              </form>
            </div>

            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Cuentas & Suscripciones ({overview?.environment})</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.83rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '2px solid var(--line)' }}>
                      <th style={{ padding: '8px 6px' }}>Cliente</th>
                      <th style={{ padding: '8px 6px' }}>Proveedor / Price o Plan ID</th>
                      <th style={{ padding: '8px 6px' }}>Estado</th>
                      <th style={{ padding: '8px 6px' }}>Fin período / Acceso</th>
                      <th style={{ padding: '8px 6px' }}>Acciones</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.accounts ?? []).map((acc) => (
                      <tr key={`${acc.account_id}-${acc.provider_subscription_id || 'm'}`} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '9px 6px' }}>
                          <strong>{acc.email}</strong>
                          <div style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>{acc.name}</div>
                        </td>
                        <td style={{ padding: '9px 6px' }}>
                          <strong>{acc.provider.toUpperCase()}</strong>
                          {acc.provider_price_or_plan_id && (
                            <div style={{ fontFamily: 'monospace', fontSize: '0.74rem', color: 'var(--muted)' }}>{acc.provider_price_or_plan_id}</div>
                          )}
                        </td>
                        <td style={{ padding: '9px 6px' }}>
                          {acc.is_active ? '🟢 Activa' : '🔴 Revocada/Inactiva'}
                          {acc.sub_status ? ` (${acc.sub_status})` : ''}
                        </td>
                        <td style={{ padding: '9px 6px' }}>{acc.expires_at || 'Sin vencimiento'}</td>
                        <td style={{ padding: '9px 6px' }}>
                          <button
                            type="button"
                            className="btn btn--secondary"
                            style={{ padding: '4px 9px', fontSize: '0.76rem' }}
                            onClick={() => handleResendActivationEmail(acc.account_id)}
                          >
                            ✉️ Reenviar email activación
                          </button>
                        </td>
                      </tr>
                    ))}
                    {(!overview || overview.accounts.length === 0) && (
                      <tr>
                        <td colSpan={5} style={{ padding: 14, color: 'var(--muted)', textAlign: 'center' }}>
                          Sin cuentas registradas en este entorno.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <h3 style={{ margin: '0 0 12px', fontSize: '1.05rem' }}>Auditoría de Webhooks (sin datos sensibles ni secretos)</h3>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                  <thead>
                    <tr style={{ textAlign: 'left', borderBottom: '2px solid var(--line)' }}>
                      <th style={{ padding: '8px 6px' }}>Procesado</th>
                      <th style={{ padding: '8px 6px' }}>Proveedor</th>
                      <th style={{ padding: '8px 6px' }}>Evento</th>
                      <th style={{ padding: '8px 6px' }}>Estado procesamiento</th>
                      <th style={{ padding: '8px 6px' }}>Detalle</th>
                      <th style={{ padding: '8px 6px' }}>Event ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.events ?? []).map((ev) => (
                      <tr key={ev.id} style={{ borderBottom: '1px solid var(--line)' }}>
                        <td style={{ padding: '8px 6px' }}>{ev.processed_at}</td>
                        <td style={{ padding: '8px 6px', fontWeight: 700, textTransform: 'uppercase' }}>{ev.provider}</td>
                        <td style={{ padding: '8px 6px' }}><code>{ev.event_type}</code></td>
                        <td style={{ padding: '8px 6px', fontWeight: 700 }}>
                          <code>{ev.processing_status}</code>
                        </td>
                        <td style={{ padding: '8px 6px', color: 'var(--muted)' }}>{ev.status_reason || '—'}</td>
                        <td style={{ padding: '8px 6px', fontFamily: 'monospace', fontSize: '0.75rem' }}>{ev.event_id}</td>
                      </tr>
                    ))}
                    {(!overview || overview.events.length === 0) && (
                      <tr>
                        <td colSpan={6} style={{ padding: 14, color: 'var(--muted)', textAlign: 'center' }}>
                          Sin eventos recibidos en este entorno.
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
