import React, { useEffect, useState, type FormEvent } from 'react';
import { parseToolsJsonResponse, toolsFetch } from './ToolsAuthGate';

const ADMIN_TOKEN_KEY = 'pizzalog_tools_admin_token';

interface BillingConfigResponse {
  environment: 'staging' | 'production';
  can_switch_mode: boolean;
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
    paddle_checkout_mode: 'overlay' | 'payment_link';
    paddle_client_token: string;
    paddle_monthly_price_usd: string;
    paddle_monthly_price_id: string;
    paddle_monthly_checkout_url: string;
    paddle_yearly_price_usd: string;
    paddle_yearly_price_id: string;
    paddle_yearly_checkout_url: string;
    paddle_quarterly_price_usd: string;
    paddle_quarterly_price_id: string;
    paddle_quarterly_checkout_url: string;
    paddle_external_validated_at: string | null;

    mercadopago_enabled: boolean;
    mercadopago_monthly_price_ars: string;
    mercadopago_monthly_url: string;
    mercadopago_monthly_plan_id: string;
    mercadopago_yearly_price_ars: string;
    mercadopago_yearly_url: string;
    mercadopago_yearly_plan_id: string;
    mercadopago_quarterly_price_ars: string;
    mercadopago_quarterly_url: string;
    mercadopago_quarterly_plan_id: string;
    mercadopago_external_validated_at: string | null;

    yearly_plan_enabled: boolean;
    quarterly_promo_enabled: boolean;
    quarterly_promo_label: string;
    guarantee_days: string;

    tools_public_url: string;
    whatsapp_phone: string;
    support_email: string;
  };
  server_secrets_status: {
    paddle_api_key_configured: boolean;
    paddle_api_key_masked: string;
    paddle_api_key_source: string;
    paddle_webhook_secret_configured: boolean;
    paddle_webhook_secret_masked: string;
    paddle_webhook_secret_source: string;
    paddle_secret_env_valid: boolean;
    paddle_secret_env_error: string | null;

    mp_access_token_configured: boolean;
    mp_access_token_masked: string;
    mp_access_token_source: string;
    mp_webhook_secret_configured: boolean;
    mp_webhook_secret_masked: string;
    mp_webhook_secret_source: string;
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
  schema_ready?: boolean;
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
  cycle?: string;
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

type AdminTab = 'overview' | 'paddle' | 'mercadopago' | 'customers' | 'diagnostics';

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

  const [tab, setTab] = useState<AdminTab>('overview');
  const [cfg, setCfg] = useState<BillingConfigResponse | null>(null);
  const [overview, setOverview] = useState<BillingOverviewResponse | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [migratingSchema, setMigratingSchema] = useState(false);
  const [savingCfg, setSavingCfg] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string>('');

  // Catálogo & Paddle
  const [paddleEnabled, setPaddleEnabled] = useState(false);
  const [paddleCheckoutMode, setPaddleCheckoutMode] = useState<'overlay' | 'payment_link'>('overlay');
  const [paddleClientToken, setPaddleClientToken] = useState('');
  const [paddleMonthlyPriceUsd, setPaddleMonthlyPriceUsd] = useState('18.99');
  const [paddleMonthlyPriceId, setPaddleMonthlyPriceId] = useState('');
  const [paddleMonthlyUrl, setPaddleMonthlyUrl] = useState('');

  const [yearlyPlanEnabled, setYearlyPlanEnabled] = useState(false);
  const [paddleYearlyPriceUsd, setPaddleYearlyPriceUsd] = useState('');
  const [paddleYearlyPriceId, setPaddleYearlyPriceId] = useState('');
  const [paddleYearlyUrl, setPaddleYearlyUrl] = useState('');

  const [quarterlyPromoEnabled, setQuarterlyPromoEnabled] = useState(false);
  const [quarterlyPromoLabel, setQuarterlyPromoLabel] = useState('Promo Lanzamiento 3 Meses');
  const [paddleQuarterlyPriceUsd, setPaddleQuarterlyPriceUsd] = useState('');
  const [paddleQuarterlyPriceId, setPaddleQuarterlyPriceId] = useState('');
  const [paddleQuarterlyUrl, setPaddleQuarterlyUrl] = useState('');

  // Mercado Pago & Comercial
  const [mpEnabled, setMpEnabled] = useState(false);
  const [mpMonthlyPriceArs, setMpMonthlyPriceArs] = useState('');
  const [mpMonthlyUrl, setMpMonthlyUrl] = useState('');
  const [mpMonthlyPlanId, setMpMonthlyPlanId] = useState('');
  const [mpYearlyPriceArs, setMpYearlyPriceArs] = useState('');
  const [mpYearlyUrl, setMpYearlyUrl] = useState('');
  const [mpYearlyPlanId, setMpYearlyPlanId] = useState('');
  const [mpQuarterlyPriceArs, setMpQuarterlyPriceArs] = useState('');
  const [mpQuarterlyUrl, setMpQuarterlyUrl] = useState('');
  const [mpQuarterlyPlanId, setMpQuarterlyPlanId] = useState('');

  const [toolsPublicUrl, setToolsPublicUrl] = useState('https://tools.pizzalog.net');
  const [whatsappPhone, setWhatsappPhone] = useState('5491100000000');
  const [supportEmail, setSupportEmail] = useState('soporte@pizzalog.net');
  const [guaranteeDays, setGuaranteeDays] = useState('7');

  // Campos de carga de secretos (solo escritura, se limpian tras guardar)
  const [newPaddleApiKey, setNewPaddleApiKey] = useState('');
  const [newPaddleWebhookSecret, setNewPaddleWebhookSecret] = useState('');
  const [newMpAccessToken, setNewMpAccessToken] = useState('');
  const [newMpWebhookSecret, setNewMpWebhookSecret] = useState('');

  // Clientes & Cuentas CRM
  const [customerSearch, setCustomerSearch] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [manualName, setManualName] = useState('');
  const [manualPassword, setManualPassword] = useState('');
  const [manualDuration, setManualDuration] = useState<'1m' | '3m' | '1y' | 'unlimited' | 'custom'>('1m');
  const [manualCustomDate, setManualCustomDate] = useState('');
  const [manualSendEmail, setManualSendEmail] = useState(false);
  const [creatingManual, setCreatingManual] = useState(false);
  const [latestActivationInfo, setLatestActivationInfo] = useState<{ email: string; link: string } | null>(null);
  const [busyAccountId, setBusyAccountId] = useState<number | null>(null);
  const [editingDateForId, setEditingDateForId] = useState<number | null>(null);
  const [customExpInput, setCustomExpInput] = useState<string>('');

  // Diagnóstico / Simulador
  const [simProvider, setSimProvider] = useState<'paddle' | 'mercadopago'>('paddle');
  const [simCycle, setSimCycle] = useState<'monthly' | 'quarterly' | 'yearly'>('monthly');
  const [simEventKind, setSimEventKind] = useState<'purchase' | 'cancel' | 'refund'>('purchase');
  const [simMode, setSimMode] = useState<'dry_run' | 'execute'>('dry_run');
  const [simEmail, setSimEmail] = useState('prueba.sandbox@example.test');
  const [simName, setSimName] = useState('Pizzería Prueba Sandbox');
  const [runningSim, setRunningSim] = useState(false);
  const [simResult, setSimResult] = useState<WebhookSimResult | null>(null);
  const [onlyNeedsReviewEvents, setOnlyNeedsReviewEvents] = useState(false);

  const hydrateForm = (data: BillingConfigResponse) => {
    setCfg(data);
    const s = data.settings;
    setPaddleEnabled(s.paddle_enabled);
    setPaddleCheckoutMode(s.paddle_checkout_mode || 'overlay');
    setPaddleClientToken(s.paddle_client_token);
    setPaddleMonthlyPriceUsd(s.paddle_monthly_price_usd || '18.99');
    setPaddleMonthlyPriceId(s.paddle_monthly_price_id);
    setPaddleMonthlyUrl(s.paddle_monthly_checkout_url || '');

    setYearlyPlanEnabled(Boolean(s.yearly_plan_enabled));
    setPaddleYearlyPriceUsd(s.paddle_yearly_price_usd || '');
    setPaddleYearlyPriceId(s.paddle_yearly_price_id || '');
    setPaddleYearlyUrl(s.paddle_yearly_checkout_url || '');

    setQuarterlyPromoEnabled(Boolean(s.quarterly_promo_enabled));
    setQuarterlyPromoLabel(s.quarterly_promo_label || 'Promo Lanzamiento 3 Meses');
    setPaddleQuarterlyPriceUsd(s.paddle_quarterly_price_usd || '');
    setPaddleQuarterlyPriceId(s.paddle_quarterly_price_id || '');
    setPaddleQuarterlyUrl(s.paddle_quarterly_checkout_url || '');

    setMpEnabled(s.mercadopago_enabled);
    setMpMonthlyPriceArs(s.mercadopago_monthly_price_ars || '');
    setMpMonthlyUrl(s.mercadopago_monthly_url || '');
    setMpMonthlyPlanId(s.mercadopago_monthly_plan_id || '');
    setMpYearlyPriceArs(s.mercadopago_yearly_price_ars || '');
    setMpYearlyUrl(s.mercadopago_yearly_url || '');
    setMpYearlyPlanId(s.mercadopago_yearly_plan_id || '');
    setMpQuarterlyPriceArs(s.mercadopago_quarterly_price_ars || '');
    setMpQuarterlyUrl(s.mercadopago_quarterly_url || '');
    setMpQuarterlyPlanId(s.mercadopago_quarterly_plan_id || '');

    setToolsPublicUrl(s.tools_public_url || 'https://tools.pizzalog.net');
    setWhatsappPhone(s.whatsapp_phone || '5491100000000');
    setSupportEmail(s.support_email || 'soporte@pizzalog.net');
    setGuaranteeDays(s.guarantee_days || '7');

    // Nunca retener texto plano en inputs de secretos después de sincronizar con el servidor
    setNewPaddleApiKey('');
    setNewPaddleWebhookSecret('');
    setNewMpAccessToken('');
    setNewMpWebhookSecret('');

    if (data.environment === 'production') {
      setSimMode('dry_run');
    }
  };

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
      }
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
      window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 2500);
    } catch {
      setBanner({ kind: 'err', text: 'No se pudo copiar automáticamente; seleccioná y copiá el texto manualmente.' });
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

  const handleSwitchMode = async (targetMode: 'staging' | 'production') => {
    if (!adminToken || !cfg || cfg.environment === targetMode) return;
    setSwitchingMode(true);
    setBanner(null);
    setSimResult(null);
    setLatestActivationInfo(null);
    try {
      const updatedCfg = await adminApi<BillingConfigResponse>('/tools/admin/billing/mode', adminToken, {
        method: 'POST',
        body: JSON.stringify({ mode: targetMode }),
      });
      hydrateForm(updatedCfg);
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
      setBanner({
        kind: 'ok',
        text:
          targetMode === 'staging'
            ? '🧪 Cambiaste a MODO PRUEBAS (SANDBOX). Cada ajuste y cuenta que crees acá queda 100% aislado de Producción.'
            : '🛡️ Cambiaste a MODO PRODUCCIÓN (COBROS REALES). Estás operando sobre la configuración y clientes reales.',
      });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo cambiar el modo operativo' });
    } finally {
      setSwitchingMode(false);
    }
  };

  const submitFullConfig = async (extraPayload: Record<string, unknown> = {}, successMsg?: string) => {
    if (!adminToken) return;
    setSavingCfg(true);
    setBanner(null);
    try {
      const bodyPayload: Record<string, unknown> = {
        paddle_enabled: paddleEnabled,
        paddle_checkout_mode: paddleCheckoutMode,
        paddle_client_token: paddleClientToken,
        paddle_monthly_price_usd: paddleMonthlyPriceUsd,
        paddle_monthly_price_id: paddleMonthlyPriceId,
        paddle_monthly_checkout_url: paddleMonthlyUrl,
        paddle_yearly_price_usd: paddleYearlyPriceUsd,
        paddle_yearly_price_id: paddleYearlyPriceId,
        paddle_yearly_checkout_url: paddleYearlyUrl,
        paddle_quarterly_price_usd: paddleQuarterlyPriceUsd,
        paddle_quarterly_price_id: paddleQuarterlyPriceId,
        paddle_quarterly_checkout_url: paddleQuarterlyUrl,

        mercadopago_enabled: mpEnabled,
        mercadopago_monthly_price_ars: mpMonthlyPriceArs,
        mercadopago_monthly_url: mpMonthlyUrl,
        mercadopago_monthly_plan_id: mpMonthlyPlanId,
        mercadopago_yearly_price_ars: mpYearlyPriceArs,
        mercadopago_yearly_url: mpYearlyUrl,
        mercadopago_yearly_plan_id: mpYearlyPlanId,
        mercadopago_quarterly_price_ars: mpQuarterlyPriceArs,
        mercadopago_quarterly_url: mpQuarterlyUrl,
        mercadopago_quarterly_plan_id: mpQuarterlyPlanId,

        yearly_plan_enabled: yearlyPlanEnabled,
        quarterly_promo_enabled: quarterlyPromoEnabled,
        quarterly_promo_label: quarterlyPromoLabel,
        guarantee_days: guaranteeDays,

        tools_public_url: toolsPublicUrl,
        whatsapp_phone: whatsappPhone,
        support_email: supportEmail,

        paddle_api_key: newPaddleApiKey,
        paddle_webhook_secret: newPaddleWebhookSecret,
        mercadopago_access_token: newMpAccessToken,
        mercadopago_webhook_secret: newMpWebhookSecret,
        ...extraPayload,
      };

      const updated = await adminApi<BillingConfigResponse>('/tools/admin/billing/config', adminToken, {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      });
      hydrateForm(updated);
      setBanner({
        kind: 'ok',
        text: successMsg || `Configuración y bóveda cifrada del modo ${updated.environment === 'staging' ? 'PRUEBAS (SANDBOX)' : 'PRODUCCIÓN'} guardadas con éxito.`,
      });
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Error al guardar configuración' });
    } finally {
      setSavingCfg(false);
    }
  };

  const handleSaveConfigForm = async (e: FormEvent) => {
    e.preventDefault();
    await submitFullConfig();
  };

  const handleClearSecret = async (secretField: 'paddle_api_key' | 'paddle_webhook_secret' | 'mercadopago_access_token' | 'mercadopago_webhook_secret', label: string) => {
    await submitFullConfig({ [`clear_${secretField}`]: true }, `Secreto ${label} eliminado de la bóveda de este entorno.`);
  };

  const handleManualAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setCreatingManual(true);
    setBanner(null);
    setLatestActivationInfo(null);
    try {
      const res = await adminApi<{
        activated: boolean;
        email: string;
        environment: string;
        expires_at: string | null;
        activation_link: string | null;
        email_sent: boolean;
      }>('/tools/admin/accounts', adminToken, {
        method: 'POST',
        body: JSON.stringify({
          email: manualEmail,
          name: manualName,
          password: manualPassword,
          duration: manualDuration === 'custom' ? '' : manualDuration,
          expires_at: manualDuration === 'custom' ? manualCustomDate : null,
          send_email: manualSendEmail,
        }),
      });
      setManualEmail('');
      setManualName('');
      setManualPassword('');
      if (res.activation_link) {
        setLatestActivationInfo({ email: res.email, link: res.activation_link });
      }
      setBanner({
        kind: 'ok',
        text: res.activation_link
          ? `Cuenta creada para ${res.email}. Copiá abajo su link de activación${res.email_sent ? ' (también se envió por email)' : ''}.`
          : `Cuenta activada con contraseña directa para ${res.email}.`,
      });
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo dar de alta la cuenta' });
    } finally {
      setCreatingManual(false);
    }
  };

  const handleGenerateOrSendActivation = async (accountId: number, sendEmail: boolean) => {
    if (!adminToken) return;
    setBusyAccountId(accountId);
    setBanner(null);
    try {
      const res = await adminApi<{ email: string; activation_link: string; email_sent: boolean }>(
        '/tools/admin/billing/resend-activation',
        adminToken,
        {
          method: 'POST',
          body: JSON.stringify({ account_id: accountId, send_email: sendEmail }),
        }
      );
      setLatestActivationInfo({ email: res.email, link: res.activation_link });
      await copyText(`act-${accountId}`, res.activation_link);
      setBanner({
        kind: 'ok',
        text: sendEmail
          ? res.email_sent
            ? `Enlace enviado por email a ${res.email} y copiado a tu portapapeles.`
            : `Enlace generado y copiado al portapapeles para ${res.email} (el servidor SMTP no despachó el correo, envialo por WhatsApp).`
          : `Enlace de activación para ${res.email} copiado al portapapeles.`,
      });
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo generar el enlace de activación' });
    } finally {
      setBusyAccountId(null);
    }
  };

  const handleUpdateAccount = async (accountId: number, patch: Record<string, unknown>, msg: string) => {
    if (!adminToken) return;
    setBusyAccountId(accountId);
    setBanner(null);
    try {
      await adminApi('/tools/admin/accounts/update', adminToken, {
        method: 'POST',
        body: JSON.stringify({ account_id: accountId, ...patch }),
      });
      setEditingDateForId(null);
      setBanner({ kind: 'ok', text: msg });
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'No se pudo actualizar la cuenta' });
    } finally {
      setBusyAccountId(null);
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
          cycle: simCycle,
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
        text: `Reconciliación completada: ${res.checked} suscripción(es) consultada(s), ${res.updated} actualizada(s), ${res.errors} error(es).`,
      });
      const ov = await adminApi<BillingOverviewResponse>('/tools/admin/billing/overview', adminToken);
      setOverview(ov);
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Falló la reconciliación' });
    } finally {
      setReconciling(false);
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
          <div className="tools-auth-kicker">Pizzalog Tools · Consola Integral de Pagos & Clientes</div>
          <h1>Acceso Administrador</h1>
          <p>Ingresá con tu usuario administrador para configurar Paddle, Mercado Pago, claves cifradas, planes y cuentas desde un único lugar.</p>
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
  const detectedMpQuarterlyId = mpQuarterlyPlanId || extractMpPlanIdFromUrl(mpQuarterlyUrl);
  const detectedMpYearlyId = mpYearlyPlanId || extractMpPlanIdFromUrl(mpYearlyUrl);

  const filteredAccounts = (overview?.accounts ?? []).filter((acc) => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      acc.email.toLowerCase().includes(q) ||
      acc.name.toLowerCase().includes(q) ||
      acc.provider.toLowerCase().includes(q) ||
      (acc.provider_subscription_id || '').toLowerCase().includes(q)
    );
  });

  const filteredEvents = (overview?.events ?? []).filter((ev) =>
    onlyNeedsReviewEvents ? ev.processing_status === 'needs_review' : true
  );

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg, #f6f3ee)', color: 'var(--ink, #1f1a17)', padding: '20px 16px 64px' }}>
      <div style={{ maxWidth: 1180, margin: '0 auto' }}>
        {/* Insignia superior inequívoca + Selector 1-clic entre Modo Pruebas (Sandbox) y Modo Producción */}
        {cfg && (
          <div
            role="status"
            style={{
              marginBottom: 14,
              padding: '12px 18px',
              borderRadius: 12,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 12,
              background: isStaging ? '#1e3a8a' : '#7f1d1d',
              color: '#fff',
              border: `2px solid ${isStaging ? '#60a5fa' : '#f87171'}`,
            }}
          >
            <div>
              <div style={{ fontWeight: 800, fontSize: '0.96rem', letterSpacing: '0.03em' }}>
                {isStaging ? '🧪 ENTORNO SERVIDOR: STAGING / PRUEBAS (SANDBOX)' : '🛡️ ENTORNO SERVIDOR: PRODUCCIÓN / COBROS REALES'}
              </div>
              <div style={{ fontSize: '0.78rem', opacity: 0.92, marginTop: 2 }}>
                {isStaging
                  ? 'Aislado de producción: usa claves Sandbox/Test y solo crea cuentas de prueba (environment=staging).'
                  : 'Operando cobros reales: exige claves Live/APP_USR y gestiona clientes reales (environment=production).'}
              </div>
            </div>

            {cfg.can_switch_mode && (
              <div style={{ display: 'flex', gap: 6, background: 'rgba(0,0,0,0.28)', padding: 4, borderRadius: 10 }}>
                <button
                  type="button"
                  disabled={switchingMode || isStaging}
                  onClick={() => handleSwitchMode('staging')}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 7,
                    border: 'none',
                    cursor: isStaging ? 'default' : 'pointer',
                    fontWeight: 800,
                    fontSize: '0.78rem',
                    background: isStaging ? '#fff' : 'transparent',
                    color: isStaging ? '#1e3a8a' : '#e2e8f0',
                  }}
                >
                  🧪 Modo Pruebas (Sandbox)
                </button>
                <button
                  type="button"
                  disabled={switchingMode || !isStaging}
                  onClick={() => handleSwitchMode('production')}
                  style={{
                    padding: '7px 12px',
                    borderRadius: 7,
                    border: 'none',
                    cursor: !isStaging ? 'default' : 'pointer',
                    fontWeight: 800,
                    fontSize: '0.78rem',
                    background: !isStaging ? '#fff' : 'transparent',
                    color: !isStaging ? '#7f1d1d' : '#e2e8f0',
                  }}
                >
                  🛡️ Modo Producción (Live)
                </button>
              </div>
            )}
          </div>
        )}

        <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18, padding: '18px 22px', background: '#fff', borderRadius: 14, border: '1px solid var(--line, #e5ddd3)' }}>
          <div>
            <div style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--brand, #b93829)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
              Pizzalog Tools · Centro de Control de Suscripciones, Secretos & Clientes
            </div>
            <h1 style={{ margin: '4px 0 0', fontSize: '1.38rem' }}>
              Configuración Autogestionable — Paddle (USD) & Mercado Pago (ARS)
            </h1>
            <div style={{ fontSize: '0.83rem', color: 'var(--muted, #6d6259)', marginTop: 2 }}>
              Administrador: <strong>{adminName}</strong> · Bóveda AES-256-GCM activa · Sin necesidad de editar archivos por FTP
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

        {/* Aviso de Migración 037 si falta alguna columna/tabla */}
        {cfg && cfg.schema_status && !cfg.schema_status.ready && (
          <div style={{ marginBottom: 16, padding: '16px 20px', borderRadius: 12, background: '#fffbeb', border: '2px solid #d97706', color: '#78350f', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <div style={{ fontWeight: 800, fontSize: '0.96rem', marginBottom: 4 }}>
                🗄️ Actualización de base de datos pendiente (Migración 037)
              </div>
              <div style={{ fontSize: '0.83rem', lineHeight: 1.5 }}>
                Aplicá la migración idempotente con un clic para habilitar todas las tablas de facturación, bóveda y auditoría:
                <div style={{ marginTop: 4, fontFamily: 'monospace', fontSize: '0.75rem' }}>
                  Pendiente: {cfg.schema_status.missing.slice(0, 6).join(', ')}{cfg.schema_status.missing.length > 6 ? '…' : ''}
                </div>
              </div>
            </div>
            <button type="button" className="btn btn--primary" onClick={handleRunMigration} disabled={migratingSchema} style={{ padding: '10px 16px', fontWeight: 700 }}>
              {migratingSchema ? 'Ejecutando migración…' : '⚡ Aplicar Migración 037 ahora'}
            </button>
          </div>
        )}

        {/* Alerta de eventos needs_review */}
        {overview && overview.stats.needs_review_count > 0 && (
          <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 10, background: '#fffbeb', border: '2px solid #f59e0b', color: '#92400e', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <span style={{ fontWeight: 700, fontSize: '0.88rem' }}>
              ⚠️ Hay {overview.stats.needs_review_count} evento(s) de webhook en estado <code>needs_review</code> (email no verificable o suscripción sin cuenta previa).
            </span>
            <button
              type="button"
              className="btn btn--secondary"
              style={{ fontSize: '0.8rem', padding: '6px 12px' }}
              onClick={() => {
                setOnlyNeedsReviewEvents(true);
                setTab('diagnostics');
              }}
            >
              Ver eventos en revisión →
            </button>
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

        {latestActivationInfo && (
          <div style={{ marginBottom: 16, padding: '14px 18px', borderRadius: 12, background: '#eff6ff', border: '1px solid #93c5fd', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 260 }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#1e40af' }}>
                🔗 Link directo de activación generado para {latestActivationInfo.email}:
              </div>
              <code style={{ display: 'block', marginTop: 4, fontSize: '0.78rem', background: '#fff', padding: '6px 8px', borderRadius: 6, border: '1px solid #bfdbfe', wordBreak: 'break-all' }}>
                {latestActivationInfo.link}
              </code>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn--primary" style={{ fontSize: '0.82rem' }} onClick={() => copyText('latest-act', latestActivationInfo.link)}>
                {copiedKey === 'latest-act' ? '✓ Copiado' : '📋 Copiar Link'}
              </button>
              <button type="button" className="btn btn--secondary" style={{ fontSize: '0.82rem' }} onClick={() => setLatestActivationInfo(null)}>
                Ocultar
              </button>
            </div>
          </div>
        )}

        {/* Navegación de 5 pestañas completas */}
        <nav style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 20 }}>
          {[
            { id: 'overview', label: '🎛️ 1. Resumen, Webhooks & Checklist' },
            { id: 'paddle', label: '🌍 2. Paddle (USD), Claves & Planes' },
            { id: 'mercadopago', label: '🇦🇷 3. Mercado Pago (ARS) & Contacto' },
            { id: 'customers', label: `👥 4. Clientes & Cuentas (${overview?.stats.total_accounts ?? 0})` },
            { id: 'diagnostics', label: '🧪 5. Probador, Reconciliación & Auditoría' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              className={`btn ${tab === item.id ? 'btn--primary' : 'btn--secondary'}`}
              style={{ padding: '10px 15px', fontSize: '0.86rem' }}
              onClick={() => setTab(item.id as AdminTab)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        {/* ========================================================================
            TAB 1: RESUMEN EJECUTIVO, URLS DE WEBHOOK Y CHECKLIST INTERACTIVO
           ======================================================================== */}
        {tab === 'overview' && cfg && (
          <div style={{ display: 'grid', gap: 18 }}>
            {/* KPIs rápidos */}
            {overview && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12 }}>
                {[
                  { label: 'Cuentas en este modo', val: overview.stats.total_accounts, color: '#1e293b' },
                  { label: 'Cuentas Activas', val: overview.stats.active_accounts, color: '#047857' },
                  { label: 'Suscripciones Paddle', val: overview.stats.paddle_active, color: '#1d4ed8' },
                  { label: 'Suscripciones Mercado Pago', val: overview.stats.mercadopago_active, color: '#b45309' },
                  { label: 'Webhooks Auditados', val: overview.stats.webhook_events_total, color: '#475569' },
                ].map((kpi) => (
                  <div key={kpi.label} style={{ background: '#fff', borderRadius: 12, padding: '14px 16px', border: '1px solid var(--line)' }}>
                    <div style={{ fontSize: '0.76rem', color: 'var(--muted)', fontWeight: 700 }}>{kpi.label}</div>
                    <div style={{ fontSize: '1.65rem', fontWeight: 800, color: kpi.color, marginTop: 4 }}>{kpi.val}</div>
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 18 }}>
              {/* Estado Paddle */}
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: `2px solid ${cfg.checklist.paddle_checkout_ready ? '#10b981' : '#cbd5e1'}`, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: '1.08rem' }}>🌍 Paddle Internacional (USD {cfg.settings.paddle_monthly_price_usd}/mes)</h3>
                    <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: '0.73rem', fontWeight: 800, background: cfg.checklist.paddle_checkout_ready ? '#d1fae5' : '#f1f5f9', color: cfg.checklist.paddle_checkout_ready ? '#065f46' : '#475569' }}>
                      {cfg.checklist.paddle_checkout_ready ? 'CHECKOUT PÚBLICO ACTIVO' : 'OCULTO (PRÓXIMAMENTE)'}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12, fontSize: '0.8rem' }}>
                    <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.paddle_config_loaded ? '#ecfdf5' : '#fef2f2', border: '1px solid #e2e8f0' }}>
                      <strong>Configuración cargada:</strong><br />
                      {cfg.checklist.paddle_config_loaded ? '✅ Lista' : '⚠️ Faltan campos'}
                    </div>
                    <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.paddle_external_validated ? '#ecfdf5' : '#fffbeb', border: '1px solid #e2e8f0' }}>
                      <strong>Validación externa real:</strong><br />
                      {cfg.checklist.paddle_external_validated ? `✅ ${cfg.settings.paddle_external_validated_at}` : '⏳ Pendiente 1er webhook'}
                    </div>
                  </div>

                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                    <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                      URL DE WEBHOOK PARA PEGAR EN PADDLE ({cfg.paddle_target_environment.toUpperCase()}):
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <code style={{ flex: 1, fontSize: '0.78rem', background: '#fff', padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                        {cfg.webhook_urls.paddle}
                      </code>
                      <button type="button" className="btn btn--primary" style={{ padding: '6px 10px', fontSize: '0.78rem' }} onClick={() => copyText('wh-pdl', cfg.webhook_urls.paddle)}>
                        {copiedKey === 'wh-pdl' ? '✓' : 'Copiar'}
                      </button>
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 6 }}>
                      Eventos a marcar: <code>{cfg.recommended_events.paddle.join(', ')}</code>
                    </div>
                  </div>

                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.83rem', lineHeight: 1.75 }}>
                    <li>
                      {cfg.checklist.paddle_token_valid ? '✅' : '❌'}{' '}
                      {cfg.settings.paddle_checkout_mode === 'payment_link'
                        ? 'URL de Payment Link válida'
                        : `Client-side Token (${isStaging ? 'test_...' : 'live_...'})`}
                    </li>
                    <li>{cfg.checklist.paddle_price_valid ? '✅' : '❌'} Price ID mensual (<code>pri_...</code>)</li>
                    <li>
                      {cfg.server_secrets_status.paddle_api_key_configured ? '✅' : '❌'} API Key cifrada{' '}
                      {cfg.server_secrets_status.paddle_api_key_masked && <code>({cfg.server_secrets_status.paddle_api_key_masked})</code>}
                    </li>
                    <li>
                      {cfg.server_secrets_status.paddle_webhook_secret_configured ? '✅' : '❌'} Webhook Secret cifrado{' '}
                      {cfg.server_secrets_status.paddle_webhook_secret_masked && <code>({cfg.server_secrets_status.paddle_webhook_secret_masked})</code>}
                    </li>
                    {!cfg.server_secrets_status.paddle_secret_env_valid && (
                      <li style={{ color: '#b91c1c', fontWeight: 700 }}>⛔ {cfg.server_secrets_status.paddle_secret_env_error}</li>
                    )}
                  </ul>
                </div>

                <button type="button" className="btn btn--secondary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setTab('paddle')}>
                  ⚙️ Configurar Paddle, Precios y Claves →
                </button>
              </section>

              {/* Estado Mercado Pago */}
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: `2px solid ${cfg.checklist.mercadopago_checkout_ready ? '#10b981' : '#cbd5e1'}`, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                    <h3 style={{ margin: 0, fontSize: '1.08rem' }}>
                      🇦🇷 Mercado Pago ({cfg.settings.mercadopago_monthly_price_ars ? `$${Number(cfg.settings.mercadopago_monthly_price_ars).toLocaleString('es-AR')} ARS` : 'ARS sin definir'})
                    </h3>
                    <span style={{ padding: '4px 10px', borderRadius: 20, fontSize: '0.73rem', fontWeight: 800, background: cfg.checklist.mercadopago_checkout_ready ? '#d1fae5' : '#f1f5f9', color: cfg.checklist.mercadopago_checkout_ready ? '#065f46' : '#475569' }}>
                      {cfg.checklist.mercadopago_checkout_ready ? 'CHECKOUT PÚBLICO ACTIVO' : 'OCULTO (PRÓXIMAMENTE)'}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12, fontSize: '0.8rem' }}>
                    <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.mercadopago_config_loaded ? '#ecfdf5' : '#fef2f2', border: '1px solid #e2e8f0' }}>
                      <strong>Configuración cargada:</strong><br />
                      {cfg.checklist.mercadopago_config_loaded ? '✅ Lista' : '⚠️ Faltan campos'}
                    </div>
                    <div style={{ padding: '8px 10px', borderRadius: 8, background: cfg.checklist.mercadopago_external_validated ? '#ecfdf5' : '#fffbeb', border: '1px solid #e2e8f0' }}>
                      <strong>Validación externa real:</strong><br />
                      {cfg.checklist.mercadopago_external_validated ? `✅ ${cfg.settings.mercadopago_external_validated_at}` : '⏳ Pendiente 1er webhook'}
                    </div>
                  </div>

                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                    <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#475569', marginBottom: 4 }}>
                      URL DE WEBHOOK PARA PEGAR EN TUS INTEGRACIONES DE MERCADO PAGO:
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <code style={{ flex: 1, fontSize: '0.78rem', background: '#fff', padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', wordBreak: 'break-all' }}>
                        {cfg.webhook_urls.mercadopago}
                      </code>
                      <button type="button" className="btn btn--primary" style={{ padding: '6px 10px', fontSize: '0.78rem' }} onClick={() => copyText('wh-mp', cfg.webhook_urls.mercadopago)}>
                        {copiedKey === 'wh-mp' ? '✓' : 'Copiar'}
                      </button>
                    </div>
                    <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: 6 }}>
                      Eventos a marcar: <code>{cfg.recommended_events.mercadopago.join(', ')}</code>
                    </div>
                  </div>

                  <ul style={{ margin: 0, paddingLeft: 18, fontSize: '0.83rem', lineHeight: 1.75 }}>
                    <li>{cfg.checklist.mercadopago_url_valid ? '✅' : '❌'} Link de suscripción y <code>preapproval_plan_id</code> mensual</li>
                    <li>{cfg.checklist.mercadopago_price_valid ? '✅' : '❌'} Precio mensual en ARS cargado</li>
                    <li>
                      {cfg.server_secrets_status.mp_access_token_configured ? '✅' : '❌'} Access Token cifrado{' '}
                      {cfg.server_secrets_status.mp_access_token_masked && <code>({cfg.server_secrets_status.mp_access_token_masked})</code>}
                    </li>
                    <li>
                      {cfg.server_secrets_status.mp_webhook_secret_configured ? '✅' : '❌'} Webhook Secret cifrado{' '}
                      {cfg.server_secrets_status.mp_webhook_secret_masked && <code>({cfg.server_secrets_status.mp_webhook_secret_masked})</code>}
                    </li>
                    {!cfg.server_secrets_status.mp_secret_env_valid && (
                      <li style={{ color: '#b91c1c', fontWeight: 700 }}>⛔ {cfg.server_secrets_status.mp_secret_env_error}</li>
                    )}
                  </ul>
                </div>

                <button type="button" className="btn btn--secondary" style={{ width: '100%', justifyContent: 'center' }} onClick={() => setTab('mercadopago')}>
                  ⚙️ Configurar Mercado Pago, Claves y Contacto →
                </button>
              </section>
            </div>
          </div>
        )}

        {/* ========================================================================
            TAB 2: PADDLE COMPLETO (MODO OVERLAY O LINK, CLAVES CIFRADAS Y PLANES)
           ======================================================================== */}
        {tab === 'paddle' && cfg && (
          <form onSubmit={handleSaveConfigForm} style={{ display: 'grid', gap: 18 }}>
            <section style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.18rem' }}>
                    🌍 Paddle Billing v2 — Configuración Completa ({isStaging ? 'Sandbox / Pruebas' : 'Producción / Live'})
                  </h2>
                  <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--muted)' }}>
                    Configurá el modo de checkout, los precios y tus claves privadas cifradas sin salir del navegador.
                  </p>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.9rem', background: '#f8fafc', padding: '8px 14px', borderRadius: 10, border: '1px solid #cbd5e1' }}>
                  <input type="checkbox" checked={paddleEnabled} onChange={(e) => setPaddleEnabled(e.target.checked)} />
                  Habilitar cobros con Paddle en la tienda pública
                </label>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 14 }}>
                <label className="field">
                  <span>Modo de apertura del Checkout</span>
                  <select value={paddleCheckoutMode} onChange={(e) => setPaddleCheckoutMode(e.target.value as 'overlay' | 'payment_link')}>
                    <option value="overlay">Ventana embebida Paddle.js v2 Overlay (Recomendado)</option>
                    <option value="payment_link">Abrir URL directa (Payment Link externo)</option>
                  </select>
                </label>

                <label className="field">
                  <span>Client-side Token ({isStaging ? 'inicia con test_...' : 'inicia con live_...'})</span>
                  <input
                    type="text"
                    placeholder={isStaging ? 'test_xxxxxxxxxxxxxxxxxxxxxx' : 'live_xxxxxxxxxxxxxxxxxxxxxx'}
                    value={paddleClientToken}
                    onChange={(e) => setPaddleClientToken(e.target.value)}
                  />
                  <small style={{ color: 'var(--muted)' }}>En Paddle → Developer Tools → Authentication → Client-side tokens.</small>
                </label>
              </div>
            </section>

            {/* Bóveda cifrada de secretos Paddle */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>🔐 Bóveda Cifrada de Claves Privadas de Paddle (AES-256-GCM)</h3>
                <p style={{ margin: '4px 0 0', fontSize: '0.82rem', color: 'var(--muted)' }}>
                  Se cifran en servidor antes de guardarse en la base de datos y nunca se reenvían en texto plano al navegador. Dejá el campo vacío para conservar la clave actual.
                </p>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
                <div style={{ padding: 14, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
                    <strong style={{ fontSize: '0.86rem' }}>Paddle API Key ({isStaging ? 'pdl_sdbx_...' : 'pdl_live_...'})</strong>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: cfg.server_secrets_status.paddle_api_key_configured ? '#047857' : '#b91c1c' }}>
                      {cfg.server_secrets_status.paddle_api_key_configured
                        ? `✅ Activa (${cfg.server_secrets_status.paddle_api_key_masked})`
                        : '❌ Sin cargar'}
                    </span>
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={cfg.server_secrets_status.paddle_api_key_configured ? 'Pegar nueva API Key solo para reemplazarla…' : isStaging ? 'pdl_sdbx_apikey_...' : 'pdl_live_apikey_...'}
                    value={newPaddleApiKey}
                    onChange={(e) => setNewPaddleApiKey(e.target.value)}
                    style={{ width: '100%' }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                    <small style={{ color: 'var(--muted)', fontSize: '0.74rem' }}>Verifica identidad real del comprador contra la API de Paddle.</small>
                    {cfg.server_secrets_status.paddle_api_key_source === 'encrypted_db' && (
                      <button type="button" className="link" style={{ fontSize: '0.75rem', color: '#b91c1c' }} onClick={() => handleClearSecret('paddle_api_key', 'Paddle API Key')}>
                        Borrar clave
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ padding: 14, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
                    <strong style={{ fontSize: '0.86rem' }}>Paddle Webhook Secret (<code>pdl_ntfset_...</code>)</strong>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: cfg.server_secrets_status.paddle_webhook_secret_configured ? '#047857' : '#b91c1c' }}>
                      {cfg.server_secrets_status.paddle_webhook_secret_configured
                        ? `✅ Activo (${cfg.server_secrets_status.paddle_webhook_secret_masked})`
                        : '❌ Sin cargar'}
                    </span>
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={cfg.server_secrets_status.paddle_webhook_secret_configured ? 'Pegar nuevo Secret Key solo para rotarlo…' : 'pdl_ntfset_...'}
                    value={newPaddleWebhookSecret}
                    onChange={(e) => setNewPaddleWebhookSecret(e.target.value)}
                    style={{ width: '100%' }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                    <small style={{ color: 'var(--muted)', fontSize: '0.74rem' }}>Valida la firma HMAC-SHA256 de cada notificación entrante.</small>
                    {cfg.server_secrets_status.paddle_webhook_secret_source === 'encrypted_db' && (
                      <button type="button" className="link" style={{ fontSize: '0.75rem', color: '#b91c1c' }} onClick={() => handleClearSecret('paddle_webhook_secret', 'Paddle Webhook Secret')}>
                        Borrar clave
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Catálogo de Planes y Precios USD */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 18 }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>🏷️ Planes y Precios en USD (Allowlist estricta de Price IDs)</h3>

              {/* Plan Mensual */}
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #cbd5e1', background: '#f8fafc', display: 'grid', gap: 12 }}>
                <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>1. Plan Mensual Principal (Activo por defecto)</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                  <label className="field">
                    <span>Precio Mensual a mostrar (USD)</span>
                    <input type="number" step="0.01" min="1" value={paddleMonthlyPriceUsd} onChange={(e) => setPaddleMonthlyPriceUsd(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Price ID Mensual en Paddle (<code>pri_...</code>)</span>
                    <input type="text" placeholder="pri_01..." value={paddleMonthlyPriceId} onChange={(e) => setPaddleMonthlyPriceId(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>URL Payment Link Mensual (opcional)</span>
                    <input type="url" placeholder="https://pay.paddle.io/..." value={paddleMonthlyUrl} onChange={(e) => setPaddleMonthlyUrl(e.target.value)} />
                  </label>
                </div>
              </div>

              {/* Promo Trimestral Opcional */}
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #e2e8f0', display: 'grid', gap: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.92rem' }}>
                  <input type="checkbox" checked={quarterlyPromoEnabled} onChange={(e) => setQuarterlyPromoEnabled(e.target.checked)} />
                  2. Habilitar Promo Trimestral / Pack 3 Meses (aplica en selector público de planes)
                </label>
                {quarterlyPromoEnabled && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                    <label className="field">
                      <span>Nombre visible de la promo</span>
                      <input type="text" value={quarterlyPromoLabel} onChange={(e) => setQuarterlyPromoLabel(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>Precio Trimestral (USD)</span>
                      <input type="number" step="0.01" min="1" placeholder="Ej: 49.99" value={paddleQuarterlyPriceUsd} onChange={(e) => setPaddleQuarterlyPriceUsd(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>Price ID Trimestral (<code>pri_...</code>)</span>
                      <input type="text" placeholder="pri_01..." value={paddleQuarterlyPriceId} onChange={(e) => setPaddleQuarterlyPriceId(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>URL Payment Link Trimestral (opcional)</span>
                      <input type="url" placeholder="https://..." value={paddleQuarterlyUrl} onChange={(e) => setPaddleQuarterlyUrl(e.target.value)} />
                    </label>
                  </div>
                )}
              </div>

              {/* Plan Anual Opcional */}
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #e2e8f0', display: 'grid', gap: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.92rem' }}>
                  <input type="checkbox" checked={yearlyPlanEnabled} onChange={(e) => setYearlyPlanEnabled(e.target.checked)} />
                  3. Habilitar Plan Anual (aplica en selector público de planes)
                </label>
                {yearlyPlanEnabled && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                    <label className="field">
                      <span>Precio Anual (USD)</span>
                      <input type="number" step="0.01" min="1" placeholder="Ej: 189.00" value={paddleYearlyPriceUsd} onChange={(e) => setPaddleYearlyPriceUsd(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>Price ID Anual (<code>pri_...</code>)</span>
                      <input type="text" placeholder="pri_01..." value={paddleYearlyPriceId} onChange={(e) => setPaddleYearlyPriceId(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>URL Payment Link Anual (opcional)</span>
                      <input type="url" placeholder="https://..." value={paddleYearlyUrl} onChange={(e) => setPaddleYearlyUrl(e.target.value)} />
                    </label>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn--primary" disabled={savingCfg} style={{ padding: '12px 22px' }}>
                  {savingCfg ? 'Guardando en bóveda…' : '💾 Guardar toda la configuración de Paddle'}
                </button>
              </div>
            </section>
          </form>
        )}

        {/* ========================================================================
            TAB 3: MERCADO PAGO COMPLETO (CLAVES CIFRADAS, PLANES ARS & CONTACTO)
           ======================================================================== */}
        {tab === 'mercadopago' && cfg && (
          <form onSubmit={handleSaveConfigForm} style={{ display: 'grid', gap: 18 }}>
            <section style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.18rem' }}>
                    🇦🇷 Mercado Pago Suscripciones — Configuración Completa ({isStaging ? 'Modo Pruebas' : 'Producción'})
                  </h2>
                  <p style={{ margin: '4px 0 0', fontSize: '0.84rem', color: 'var(--muted)' }}>
                    Pegá el link del plan de suscripción de Mercado Pago: el sistema detecta automáticamente el <code>preapproval_plan_id</code>.
                  </p>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.9rem', background: '#f8fafc', padding: '8px 14px', borderRadius: 10, border: '1px solid #cbd5e1' }}>
                  <input type="checkbox" checked={mpEnabled} onChange={(e) => setMpEnabled(e.target.checked)} />
                  Habilitar cobros con Mercado Pago en la tienda pública
                </label>
              </div>

              {/* Bóveda de Secretos Mercado Pago */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 16 }}>
                <div style={{ padding: 14, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
                    <strong style={{ fontSize: '0.86rem' }}>Access Token ({isStaging ? 'TEST-... o APP_USR-...' : 'APP_USR-...'})</strong>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: cfg.server_secrets_status.mp_access_token_configured ? '#047857' : '#b91c1c' }}>
                      {cfg.server_secrets_status.mp_access_token_configured
                        ? `✅ Activo (${cfg.server_secrets_status.mp_access_token_masked})`
                        : '❌ Sin cargar'}
                    </span>
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={cfg.server_secrets_status.mp_access_token_configured ? 'Pegar nuevo Access Token solo para reemplazarlo…' : isStaging ? 'TEST-...' : 'APP_USR-...'}
                    value={newMpAccessToken}
                    onChange={(e) => setNewMpAccessToken(e.target.value)}
                    style={{ width: '100%' }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                    <small style={{ color: 'var(--muted)', fontSize: '0.74rem' }}>Consulta estado y email real de la suscripción en la API de MP.</small>
                    {cfg.server_secrets_status.mp_access_token_source === 'encrypted_db' && (
                      <button type="button" className="link" style={{ fontSize: '0.75rem', color: '#b91c1c' }} onClick={() => handleClearSecret('mercadopago_access_token', 'Access Token MP')}>
                        Borrar clave
                      </button>
                    )}
                  </div>
                </div>

                <div style={{ padding: 14, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 8 }}>
                    <strong style={{ fontSize: '0.86rem' }}>Clave Secreta de Webhooks (<code>x-signature</code>)</strong>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: cfg.server_secrets_status.mp_webhook_secret_configured ? '#047857' : '#b91c1c' }}>
                      {cfg.server_secrets_status.mp_webhook_secret_configured
                        ? `✅ Activa (${cfg.server_secrets_status.mp_webhook_secret_masked})`
                        : '❌ Sin cargar'}
                    </span>
                  </div>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={cfg.server_secrets_status.mp_webhook_secret_configured ? 'Pegar nueva Clave Secreta solo para rotarla…' : 'Clave secreta del panel Tus Integraciones → Webhooks'}
                    value={newMpWebhookSecret}
                    onChange={(e) => setNewMpWebhookSecret(e.target.value)}
                    style={{ width: '100%' }}
                  />
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6 }}>
                    <small style={{ color: 'var(--muted)', fontSize: '0.74rem' }}>Valida firma HMAC-SHA256 (x-signature + x-request-id).</small>
                    {cfg.server_secrets_status.mp_webhook_secret_source === 'encrypted_db' && (
                      <button type="button" className="link" style={{ fontSize: '0.75rem', color: '#b91c1c' }} onClick={() => handleClearSecret('mercadopago_webhook_secret', 'Webhook Secret MP')}>
                        Borrar clave
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Plan Mensual ARS */}
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #cbd5e1', background: '#f8fafc', display: 'grid', gap: 12 }}>
                <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>1. Suscripción Mensual en ARS</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
                  <label className="field">
                    <span>Precio Mensual Fijo en ARS</span>
                    <input type="number" min="1" step="1" placeholder="Ej: 22900" value={mpMonthlyPriceArs} onChange={(e) => setMpMonthlyPriceArs(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Link de Suscripción Mensual Mercado Pago</span>
                    <input
                      type="url"
                      placeholder="https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=..."
                      value={mpMonthlyUrl}
                      onChange={(e) => {
                        const val = e.target.value;
                        setMpMonthlyUrl(val);
                        const autoId = extractMpPlanIdFromUrl(val);
                        if (autoId) setMpMonthlyPlanId(autoId);
                      }}
                    />
                  </label>
                  <label className="field">
                    <span><code>preapproval_plan_id</code> Mensual</span>
                    <input type="text" placeholder="Se extrae solo al pegar el link" value={detectedMpMonthlyId} onChange={(e) => setMpMonthlyPlanId(e.target.value)} />
                  </label>
                </div>
              </div>

              {/* Promo Trimestral ARS */}
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #e2e8f0', display: 'grid', gap: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.92rem' }}>
                  <input type="checkbox" checked={quarterlyPromoEnabled} onChange={(e) => setQuarterlyPromoEnabled(e.target.checked)} />
                  2. Habilitar Promo Trimestral en ARS ({quarterlyPromoLabel})
                </label>
                {quarterlyPromoEnabled && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
                    <label className="field">
                      <span>Precio Trimestral en ARS</span>
                      <input type="number" min="1" step="1" placeholder="Ej: 59900" value={mpQuarterlyPriceArs} onChange={(e) => setMpQuarterlyPriceArs(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>Link Suscripción Trimestral Mercado Pago</span>
                      <input
                        type="url"
                        placeholder="https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=..."
                        value={mpQuarterlyUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setMpQuarterlyUrl(val);
                          const autoId = extractMpPlanIdFromUrl(val);
                          if (autoId) setMpQuarterlyPlanId(autoId);
                        }}
                      />
                    </label>
                    <label className="field">
                      <span><code>preapproval_plan_id</code> Trimestral</span>
                      <input type="text" value={detectedMpQuarterlyId} onChange={(e) => setMpQuarterlyPlanId(e.target.value)} />
                    </label>
                  </div>
                )}
              </div>

              {/* Plan Anual ARS */}
              <div style={{ padding: 16, borderRadius: 12, border: '1px solid #e2e8f0', display: 'grid', gap: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: '0.92rem' }}>
                  <input type="checkbox" checked={yearlyPlanEnabled} onChange={(e) => setYearlyPlanEnabled(e.target.checked)} />
                  3. Habilitar Plan Anual en ARS
                </label>
                {yearlyPlanEnabled && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 12 }}>
                    <label className="field">
                      <span>Precio Anual en ARS</span>
                      <input type="number" min="1" step="1" placeholder="Ej: 229000" value={mpYearlyPriceArs} onChange={(e) => setMpYearlyPriceArs(e.target.value)} />
                    </label>
                    <label className="field">
                      <span>Link Suscripción Anual Mercado Pago</span>
                      <input
                        type="url"
                        placeholder="https://www.mercadopago.com.ar/subscriptions/checkout?preapproval_plan_id=..."
                        value={mpYearlyUrl}
                        onChange={(e) => {
                          const val = e.target.value;
                          setMpYearlyUrl(val);
                          const autoId = extractMpPlanIdFromUrl(val);
                          if (autoId) setMpYearlyPlanId(autoId);
                        }}
                      />
                    </label>
                    <label className="field">
                      <span><code>preapproval_plan_id</code> Anual</span>
                      <input type="text" value={detectedMpYearlyId} onChange={(e) => setMpYearlyPlanId(e.target.value)} />
                    </label>
                  </div>
                )}
              </div>
            </section>

            {/* Datos generales de soporte, URL de activación y garantía */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 24, border: '1px solid var(--line)', display: 'grid', gap: 14 }}>
              <h3 style={{ margin: 0, fontSize: '1.05rem' }}>📞 Datos Comerciales, Garantía y Enlaces de Activación</h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                <label className="field">
                  <span>URL Pública de Pizzalog Tools (base de links <code>?activate=</code>)</span>
                  <input type="url" value={toolsPublicUrl} onChange={(e) => setToolsPublicUrl(e.target.value)} />
                </label>
                <label className="field">
                  <span>WhatsApp Comercial / Soporte (solo números con cód. país)</span>
                  <input type="text" placeholder="54911..." value={whatsappPhone} onChange={(e) => setWhatsappPhone(e.target.value)} />
                </label>
                <label className="field">
                  <span>Email de Soporte Comercial</span>
                  <input type="email" value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span>Días de Garantía comercial visible (0 para ocultar)</span>
                  <input type="number" min="0" max="90" value={guaranteeDays} onChange={(e) => setGuaranteeDays(e.target.value)} />
                </label>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn--primary" disabled={savingCfg} style={{ padding: '12px 22px' }}>
                  {savingCfg ? 'Guardando…' : '💾 Guardar Mercado Pago y Datos Comerciales'}
                </button>
              </div>
            </section>
          </form>
        )}

        {/* ========================================================================
            TAB 4: CLIENTES & CUENTAS TOOLS (ALTA MANUAL, LINKS Y VENCIMIENTOS)
           ======================================================================== */}
        {tab === 'customers' && (
          <div style={{ display: 'grid', gap: 18 }}>
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <h2 style={{ margin: '0 0 6px', fontSize: '1.12rem' }}>
                ➕ Crear o Renovar Cuenta Manualmente (Transferencia, Efectivo o Cortesía)
              </h2>
              <p style={{ margin: '0 0 14px', fontSize: '0.83rem', color: 'var(--muted)' }}>
                Si dejás la contraseña en blanco, el sistema te genera un <strong>link de activación seguro</strong> para que el cliente elija su propia clave.
              </p>

              <form onSubmit={handleManualAccount} style={{ display: 'grid', gap: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
                  <label className="field">
                    <span>Email del cliente *</span>
                    <input type="email" required placeholder="cliente@pizzeria.com" value={manualEmail} onChange={(e) => setManualEmail(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Nombre / Negocio *</span>
                    <input type="text" required placeholder="Pizzería Don Mateo" value={manualName} onChange={(e) => setManualName(e.target.value)} />
                  </label>
                  <label className="field">
                    <span>Contraseña inicial (opcional, mín. 12 caract.)</span>
                    <input
                      type="password"
                      minLength={12}
                      placeholder="Vacío = generar link de activación"
                      value={manualPassword}
                      onChange={(e) => setManualPassword(e.target.value)}
                    />
                  </label>
                  <label className="field">
                    <span>Duración del acceso</span>
                    <select value={manualDuration} onChange={(e) => setManualDuration(e.target.value as typeof manualDuration)}>
                      <option value="1m">1 Mes (+30 días)</option>
                      <option value="3m">3 Meses (+90 días)</option>
                      <option value="1y">1 Año</option>
                      <option value="unlimited">Ilimitado (sin vencimiento)</option>
                      <option value="custom">Fecha exacta…</option>
                    </select>
                  </label>
                  {manualDuration === 'custom' && (
                    <label className="field">
                      <span>Fecha de vencimiento</span>
                      <input type="date" required value={manualCustomDate} onChange={(e) => setManualCustomDate(e.target.value)} />
                    </label>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.84rem' }}>
                    <input type="checkbox" checked={manualSendEmail} onChange={(e) => setManualSendEmail(e.target.checked)} disabled={manualPassword.trim() !== ''} />
                    Enviar también email automático de bienvenida/activación por SMTP
                  </label>
                  <button type="submit" className="btn btn--primary" disabled={creatingManual}>
                    {creatingManual ? 'Procesando…' : '✅ Crear / Habilitar Cuenta'}
                  </button>
                </div>
              </form>
            </section>

            {/* Tabla CRM de Cuentas */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 14 }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>
                  👥 Cuentas de Pizzalog Tools en modo {isStaging ? 'PRUEBAS (SANDBOX)' : 'PRODUCCIÓN'} ({filteredAccounts.length})
                </h3>
                <input
                  type="search"
                  placeholder="Buscar por email, nombre o proveedor…"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  style={{ minWidth: 260, padding: '8px 12px', borderRadius: 8, border: '1px solid var(--line)', fontSize: '0.85rem' }}
                />
              </div>

              {filteredAccounts.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.86rem', color: 'var(--muted)' }}>No hay cuentas para mostrar en este entorno.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
                        <th style={{ padding: '8px 6px' }}>Cliente</th>
                        <th style={{ padding: '8px 6px' }}>Estado</th>
                        <th style={{ padding: '8px 6px' }}>Origen / Plan</th>
                        <th style={{ padding: '8px 6px' }}>Vencimiento</th>
                        <th style={{ padding: '8px 6px' }}>Acciones rápidas</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAccounts.map((acc) => {
                        const isBusy = busyAccountId === acc.account_id;
                        return (
                          <tr key={`${acc.account_id}-${acc.provider_subscription_id || 'm'}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={{ padding: '10px 6px' }}>
                              <div style={{ fontWeight: 700 }}>{acc.email}</div>
                              <div style={{ color: 'var(--muted)', fontSize: '0.76rem' }}>{acc.name}</div>
                            </td>
                            <td style={{ padding: '10px 6px' }}>
                              <span
                                style={{
                                  display: 'inline-block',
                                  padding: '2px 8px',
                                  borderRadius: 12,
                                  fontWeight: 700,
                                  fontSize: '0.74rem',
                                  background: acc.is_active ? '#d1fae5' : '#fee2e2',
                                  color: acc.is_active ? '#065f46' : '#991b1b',
                                }}
                              >
                                {acc.is_active ? '🟢 Activa' : '⛔ Suspendida'}
                              </span>
                              <div style={{ fontSize: '0.73rem', color: 'var(--muted)', marginTop: 3 }}>
                                {acc.has_password ? '🔑 Con clave definida' : '⏳ Sin clave aún'}
                              </div>
                            </td>
                            <td style={{ padding: '10px 6px' }}>
                              <strong>{acc.provider.toUpperCase()}</strong>
                              {acc.plan ? ` · ${acc.plan}` : ''}
                              {acc.sub_status && (
                                <div style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>Sub: {acc.sub_status}</div>
                              )}
                            </td>
                            <td style={{ padding: '10px 6px' }}>
                              <div>{acc.expires_at ? acc.expires_at.slice(0, 10) : '∞ Ilimitada'}</div>
                              {editingDateForId === acc.account_id ? (
                                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                                  <input
                                    type="date"
                                    value={customExpInput}
                                    onChange={(e) => setCustomExpInput(e.target.value)}
                                    style={{ fontSize: '0.75rem', padding: '2px 4px' }}
                                  />
                                  <button
                                    type="button"
                                    className="btn btn--primary"
                                    style={{ padding: '2px 6px', fontSize: '0.72rem' }}
                                    disabled={isBusy}
                                    onClick={() => handleUpdateAccount(acc.account_id, { expires_at: customExpInput }, `Vencimiento actualizado para ${acc.email}.`)}
                                  >
                                    OK
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  className="link"
                                  style={{ fontSize: '0.73rem' }}
                                  onClick={() => {
                                    setEditingDateForId(acc.account_id);
                                    setCustomExpInput(acc.expires_at ? acc.expires_at.slice(0, 10) : '');
                                  }}
                                >
                                  Elegir fecha…
                                </button>
                              )}
                            </td>
                            <td style={{ padding: '10px 6px' }}>
                              <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.74rem' }}
                                  disabled={isBusy}
                                  onClick={() => handleGenerateOrSendActivation(acc.account_id, false)}
                                  title="Genera y copia el enlace para definir/resetear contraseña"
                                >
                                  {copiedKey === `act-${acc.account_id}` ? '✓ Link copiado' : '🔗 Copiar link'}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.74rem' }}
                                  disabled={isBusy}
                                  onClick={() => handleGenerateOrSendActivation(acc.account_id, true)}
                                  title="Envía el enlace de activación por correo SMTP"
                                >
                                  ✉️ Email
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.74rem' }}
                                  disabled={isBusy}
                                  onClick={() => handleUpdateAccount(acc.account_id, { extend_preset: '1m', is_active: true }, `Se sumaron 30 días a ${acc.email}.`)}
                                >
                                  +30d
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.74rem' }}
                                  disabled={isBusy}
                                  onClick={() => handleUpdateAccount(acc.account_id, { extend_preset: '1y', is_active: true }, `Se sumó 1 año a ${acc.email}.`)}
                                >
                                  +1a
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.74rem' }}
                                  disabled={isBusy}
                                  onClick={() => handleUpdateAccount(acc.account_id, { extend_preset: 'unlimited', is_active: true }, `${acc.email} ahora tiene vigencia ilimitada.`)}
                                >
                                  ∞
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.74rem', color: acc.is_active ? '#b91c1c' : '#047857' }}
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleUpdateAccount(
                                      acc.account_id,
                                      { is_active: !acc.is_active },
                                      acc.is_active ? `Cuenta ${acc.email} suspendida.` : `Cuenta ${acc.email} reactivada.`
                                    )
                                  }
                                >
                                  {acc.is_active ? '⏸️ Suspender' : '▶️ Reactivar'}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* ========================================================================
            TAB 5: DIAGNÓSTICO DE WEBHOOKS, RECONCILIACIÓN Y AUDITORÍA
           ======================================================================== */}
        {tab === 'diagnostics' && cfg && (
          <div style={{ display: 'grid', gap: 18 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(330px, 1fr))', gap: 18 }}>
              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
                <h2 style={{ margin: '0 0 8px', fontSize: '1.1rem' }}>🧪 Probador Criptográfico y de Flujo de Webhooks</h2>
                <p style={{ margin: '0 0 14px', fontSize: '0.82rem', color: 'var(--muted)' }}>
                  Verifica que tu firma HMAC y Price/Plan ID estén listos. En <strong>Modo Pruebas (Sandbox)</strong> también podés simular el alta/baja completa de una cuenta de prueba.
                </p>

                <form onSubmit={handleRunSimulation} style={{ display: 'grid', gap: 10 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <label className="field">
                      <span>Proveedor</span>
                      <select value={simProvider} onChange={(e) => setSimProvider(e.target.value as 'paddle' | 'mercadopago')}>
                        <option value="paddle">Paddle</option>
                        <option value="mercadopago">Mercado Pago</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>Ciclo a verificar</span>
                      <select value={simCycle} onChange={(e) => setSimCycle(e.target.value as 'monthly' | 'quarterly' | 'yearly')}>
                        <option value="monthly">Mensual</option>
                        <option value="quarterly">Trimestral</option>
                        <option value="yearly">Anual</option>
                      </select>
                    </label>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <label className="field">
                      <span>Tipo de evento</span>
                      <select value={simEventKind} onChange={(e) => setSimEventKind(e.target.value as 'purchase' | 'cancel' | 'refund')}>
                        <option value="purchase">Compra / Renovación</option>
                        <option value="cancel">Cancelación diferida</option>
                        <option value="refund">Reembolso inmediato</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>Modo de ejecución</span>
                      <select value={isStaging ? simMode : 'dry_run'} disabled={!isStaging} onChange={(e) => setSimMode(e.target.value as 'dry_run' | 'execute')}>
                        <option value="dry_run">Solo diagnóstico en seco (sin escribir BD)</option>
                        {isStaging && <option value="execute">Simular alta/baja real en BD Sandbox</option>}
                      </select>
                    </label>
                  </div>

                  {isStaging && simMode === 'execute' && (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                      <label className="field">
                        <span>Email de prueba</span>
                        <input type="email" required value={simEmail} onChange={(e) => setSimEmail(e.target.value)} />
                      </label>
                      <label className="field">
                        <span>Nombre de prueba</span>
                        <input type="text" required value={simName} onChange={(e) => setSimName(e.target.value)} />
                      </label>
                    </div>
                  )}

                  <button type="submit" className="btn btn--primary" disabled={runningSim}>
                    {runningSim ? 'Verificando…' : '▶ Ejecutar prueba de Webhook'}
                  </button>
                </form>

                {simResult && (
                  <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px solid #cbd5e1', fontSize: '0.82rem', lineHeight: 1.6 }}>
                    <div><strong>Firma HMAC:</strong> {simResult.signature_verified ? '✅ Verificada con éxito' : '❌ Falta configurar Webhook Secret en pestaña del proveedor'}</div>
                    <div><strong>ID de Plan/Precio configurado:</strong> <code>{simResult.configured_price_or_plan_id || 'Sin configurar'}</code></div>
                    <div><strong>Resultado:</strong> <code>{simResult.status}</code></div>
                    {simResult.provisioned && (
                      <div><strong>Cuenta Sandbox impactada:</strong> #{simResult.provisioned.account_id} ({simResult.provisioned.environment})</div>
                    )}
                  </div>
                )}
              </section>

              <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 14 }}>
                <div>
                  <h2 style={{ margin: '0 0 8px', fontSize: '1.1rem' }}>🔄 Reconciliación Directa con Paddle & Mercado Pago</h2>
                  <p style={{ margin: '0 0 12px', fontSize: '0.83rem', color: 'var(--muted)', lineHeight: 1.55 }}>
                    Consulta las APIs oficiales de ambos proveedores para sincronizar fechas de renovación, vencimientos de gracia o bajas en caso de que algún webhook externo se haya demorado.
                  </p>
                  <div style={{ padding: 12, borderRadius: 10, background: '#f8fafc', border: '1px solid #e2e8f0', fontSize: '0.78rem', color: '#475569' }}>
                    <strong>Tip Ferozo / DonWeb (Cron opcional):</strong><br />
                    <code>php backend/tools/reconcile_tools_billing_cli.php --env=production</code>
                  </div>
                </div>
                <button type="button" className="btn btn--primary" onClick={handleReconcile} disabled={reconciling} style={{ justifyContent: 'center' }}>
                  {reconciling ? 'Sincronizando con proveedores…' : '🔄 Reconciliar suscripciones ahora'}
                </button>
              </section>
            </div>

            {/* Historial de eventos de webhook */}
            <section style={{ background: '#fff', borderRadius: 14, padding: 22, border: '1px solid var(--line)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem' }}>📜 Registro de Auditoría de Webhooks ({filteredEvents.length})</h3>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.82rem', fontWeight: 700 }}>
                  <input type="checkbox" checked={onlyNeedsReviewEvents} onChange={(e) => setOnlyNeedsReviewEvents(e.target.checked)} />
                  Mostrar solo eventos en <code>needs_review</code>
                </label>
              </div>

              {filteredEvents.length === 0 ? (
                <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--muted)' }}>No hay eventos registrados con este filtro.</p>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                    <thead>
                      <tr style={{ borderBottom: '2px solid #e2e8f0', textAlign: 'left' }}>
                        <th style={{ padding: '8px 6px' }}>Fecha</th>
                        <th style={{ padding: '8px 6px' }}>Proveedor</th>
                        <th style={{ padding: '8px 6px' }}>Evento</th>
                        <th style={{ padding: '8px 6px' }}>Event ID</th>
                        <th style={{ padding: '8px 6px' }}>Estado</th>
                        <th style={{ padding: '8px 6px' }}>Detalle</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredEvents.map((ev) => (
                        <tr key={ev.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                          <td style={{ padding: '8px 6px', whiteSpace: 'nowrap' }}>{ev.processed_at || ev.occurred_at || '—'}</td>
                          <td style={{ padding: '8px 6px', fontWeight: 700 }}>{ev.provider}</td>
                          <td style={{ padding: '8px 6px' }}><code>{ev.event_type}</code></td>
                          <td style={{ padding: '8px 6px', fontFamily: 'monospace', fontSize: '0.74rem' }}>{ev.event_id}</td>
                          <td style={{ padding: '8px 6px' }}>
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: 10,
                                fontWeight: 700,
                                fontSize: '0.73rem',
                                background:
                                  ev.processing_status === 'processed'
                                    ? '#d1fae5'
                                    : ev.processing_status === 'needs_review'
                                      ? '#fef3c7'
                                      : '#f1f5f9',
                                color:
                                  ev.processing_status === 'processed'
                                    ? '#065f46'
                                    : ev.processing_status === 'needs_review'
                                      ? '#92400e'
                                      : '#475569',
                              }}
                            >
                              {ev.processing_status}
                            </span>
                          </td>
                          <td style={{ padding: '8px 6px', color: 'var(--muted)' }}>{ev.status_reason || 'OK'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
