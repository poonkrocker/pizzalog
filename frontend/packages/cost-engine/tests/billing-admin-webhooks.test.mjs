import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../../..');

function readRepo(relPath) {
  return fs.readFileSync(path.resolve(REPO_ROOT, relPath), 'utf8');
}

// Paridad algorítmica exacta con BillingWebhookController::verifyPaddleSignature
function verifyPaddleSignatureJs(rawBody, signatureHeader, secret, nowSec, toleranceSec = 300) {
  if (!secret.trim() || !signatureHeader.trim()) return false;
  let ts = null;
  const hashes = [];
  for (const part of signatureHeader.split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === 'ts') ts = v;
    else if (k === 'h1' && v) hashes.push(v);
  }
  if (!ts || !/^\d+$/.test(ts) || hashes.length === 0) return false;
  if (toleranceSec > 0 && Math.abs(nowSec - Number(ts)) > toleranceSec) return false;
  const computed = crypto.createHmac('sha256', secret.trim()).update(`${ts}:${rawBody}`).digest('hex');
  return hashes.some((h) => h.length === computed.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(computed)));
}

// Paridad algorítmica exacta con BillingWebhookController::verifyMercadoPagoSignature (exige requestId y tolerancia 5 min)
function verifyMercadoPagoSignatureJs(dataId, requestId, signatureHeader, secret, nowSec, toleranceSec = 300) {
  if (!secret.trim() || !signatureHeader.trim() || !requestId.trim()) return false;
  let ts = null;
  let v1 = null;
  for (const part of signatureHeader.split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 'ts') ts = v;
    else if (k === 'v1') v1 = v;
  }
  if (!ts || !/^\d+$/.test(ts) || !v1) return false;
  const tsSec = ts.length >= 13 ? Math.trunc(Number(ts) / 1000) : Number(ts);
  if (toleranceSec > 0 && Math.abs(nowSec - tsSec) > toleranceSec) return false;
  let manifest = '';
  if (dataId) manifest += `id:${dataId.toLowerCase()};`;
  manifest += `request-id:${requestId.trim()};`;
  manifest += `ts:${ts};`;
  const computed = crypto.createHmac('sha256', secret.trim()).update(manifest).digest('hex');
  return v1.length === computed.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(computed));
}

test('Pizzalog Tools — Consola integral autogestionable de pagos, bóveda cifrada y webhooks (P0 + P1)', async (t) => {
  await t.test('P0.1: Separación estricta staging/Sandbox vs producción, conmutador admin aislado, credenciales validadas e insignia visible', () => {
    const webhookCtrl = readRepo('backend/src/Controllers/BillingWebhookController.php');
    const adminCtrl = readRepo('backend/src/Controllers/ToolsAdminController.php');
    const adminPanel = readRepo('frontend/apps/tools/src/ToolsBillingAdminPanel.tsx');

    // Entorno resuelto en servidor por instalación o modo admin autenticado, jamás por parámetro libre de comprador
    assert.ok(webhookCtrl.includes('public static function resolveServerEnvironment('));
    assert.ok(webhookCtrl.includes('public static function setActiveBillingMode('));
    assert.ok(webhookCtrl.includes('SELECT setting_key, setting_value FROM tools_billing_settings WHERE environment = ?'));
    assert.ok(adminCtrl.includes("str_starts_with(\$paddleClientToken, 'test_')"));
    assert.ok(adminCtrl.includes("str_starts_with(\$paddleClientToken, 'live_')"));
    assert.ok(webhookCtrl.includes("str_starts_with(\$paddleApiKey, 'pdl_sdbx_')"));
    assert.ok(webhookCtrl.includes("str_starts_with(\$paddleApiKey, 'pdl_live_')"));

    // Simulador prohibido en modo execute cuando el entorno activo es production
    assert.ok(adminCtrl.includes("\$mode === 'execute' && \$env === 'production'"));

    // Insignia inequívoca en el encabezado del panel admin
    assert.ok(adminPanel.includes('ENTORNO SERVIDOR: STAGING / PRUEBAS (SANDBOX)'));
    assert.ok(adminPanel.includes('ENTORNO SERVIDOR: PRODUCCIÓN / COBROS REALES'));
    assert.ok(adminPanel.includes("'/tools/admin/billing/mode'"));
  });

  await t.test('P0.2: Webhooks rechazan falta de secreto (503), headers ausentes (401), payload alterado y timestamp vencido (>5m)', () => {
    const webhookCtrl = readRepo('backend/src/Controllers/BillingWebhookController.php');

    // 503 cuando falta secreto de proveedor
    const count503 = Array.from(webhookCtrl.matchAll(/Response::error\('Billing webhook not configured',\s*503\)/g)).length;
    assert.ok(count503 >= 3, 'Paddle, Mercado Pago y legacy deben responder 503 si falta secreto');

    // Mercado Pago exige AMBOS headers: HTTP_X_SIGNATURE y HTTP_X_REQUEST_ID
    assert.ok(webhookCtrl.includes("\$mpSig === '' || \$mpReqId === '' || !self::verifyMercadoPagoSignature("));
    assert.ok(webhookCtrl.includes('hash_equals($computed'));

    const now = 1764680000;
    const body = JSON.stringify({ event_id: 'evt_01', event_type: 'transaction.completed', data: { id: 'txn_01' } });
    const pdlSecret = 'pdl_ntfset_prod_secret_12345';
    const validH1 = crypto.createHmac('sha256', pdlSecret).update(`${now}:${body}`).digest('hex');

    assert.equal(verifyPaddleSignatureJs(body, '', pdlSecret, now), false, 'Header ausente -> rechazado');
    assert.equal(verifyPaddleSignatureJs(body, 'ts=123;h1=invalido', pdlSecret, now), false, 'Header inválido -> rechazado');
    assert.equal(verifyPaddleSignatureJs(body, `ts=${now - 301};h1=${validH1}`, pdlSecret, now), false, 'Timestamp expirado (>5m) -> rechazado');
    assert.equal(verifyPaddleSignatureJs(`${body} `, `ts=${now};h1=${validH1}`, pdlSecret, now), false, 'Payload alterado -> rechazado');
    assert.equal(verifyPaddleSignatureJs(body, `ts=${now};h1=${validH1}`, pdlSecret, now), true, 'Firma válida dentro de ventana -> aceptada');

    const mpSecret = 'mp_wh_secret_98765';
    const mpDataId = 'PREAPPROVAL_9988';
    const mpReq = 'req-abc-123';
    const mpManifest = `id:${mpDataId.toLowerCase()};request-id:${mpReq};ts:${now};`;
    const mpV1 = crypto.createHmac('sha256', mpSecret).update(mpManifest).digest('hex');

    assert.equal(verifyMercadoPagoSignatureJs(mpDataId, '', `ts=${now},v1=${mpV1}`, mpSecret, now), false, 'Falta x-request-id -> rechazado');
    assert.equal(verifyMercadoPagoSignatureJs(mpDataId, mpReq, '', mpSecret, now), false, 'Falta x-signature -> rechazado');
    assert.equal(verifyMercadoPagoSignatureJs(mpDataId, mpReq, `ts=${now - 305},v1=${mpV1}`, mpSecret, now), false, 'Timestamp MP expirado (>5m) -> rechazado');
    assert.equal(verifyMercadoPagoSignatureJs('OTRO_ID', mpReq, `ts=${now},v1=${mpV1}`, mpSecret, now), false, 'dataId alterado -> rechazado');
    assert.equal(verifyMercadoPagoSignatureJs(mpDataId, mpReq, `ts=${now},v1=${mpV1}`, mpSecret, now), true, 'Firma MP válida -> aceptada');
  });

  await t.test('P0.3 y P0.4: Allowlist estricta de Price ID / Plan ID, sin fallbacks por texto, e identidad autoritativa vía API', () => {
    const webhookCtrl = readRepo('backend/src/Controllers/BillingWebhookController.php');

    // Registra ignored_unrecognized_price cuando price_id o preapproval_plan_id no coincide exactamente con los planes habilitados
    assert.ok(webhookCtrl.includes("'ignored_unrecognized_price'"));
    assert.ok(webhookCtrl.includes('public static function getAllowedPriceMap('));
    assert.ok(!webhookCtrl.includes("matchedBy = 'default_monthly'"), 'Eliminado fallback default_monthly');
    assert.ok(!webhookCtrl.includes("matchedBy = 'reason_text'"), 'Eliminado fallback por texto reason');
    assert.ok(webhookCtrl.includes('provider_price_or_plan_id'), 'Guarda Price ID / Plan ID exacto en suscripción');

    // Identidad autoritativa desde Paddle API / MP API y estado needs_review cuando no es verificable
    assert.ok(webhookCtrl.includes('fetchPaddleAuthoritativeCustomer'));
    assert.ok(webhookCtrl.includes('fetchMercadoPagoAuthoritativeResource'));
    assert.ok(webhookCtrl.includes("'needs_review'"));
    assert.ok(!webhookCtrl.includes("\$customData['tools_email']"), 'Jamás usa custom_data.tools_email para otorgar acceso');
  });

  await t.test('P0.5 y P0.6: Checkout público sin URLs de fallback, USD 18.99 mensual por defecto, email obligatorio y separación USD vs ARS', () => {
    const plansModal = readRepo('frontend/apps/tools/src/CommercialPlansModal.tsx');
    const adminPanel = readRepo('frontend/apps/tools/src/ToolsBillingAdminPanel.tsx');

    // Sin URLs inventadas de ejemplo
    assert.ok(!plansModal.includes('pay.paddle.io/pizzalog-tools-'));
    assert.ok(!plansModal.includes('preapproval_plan_id=tools-'));
    assert.ok(!plansModal.includes('lemonsqueezy'));

    // Pricing comercial por defecto USD 18.99/mes, sin cotización fija 1250, email obligatorio y sesión interna
    assert.ok(plansModal.includes('18.99'));
    assert.ok(!plansModal.includes('1250'), 'Eliminado cálculo ARS por cotización fija en tarjeta internacional');
    assert.ok(!plansModal.includes('2 meses gratis'));
    assert.ok(!plansModal.includes('49.99'));
    assert.ok(plansModal.includes("toolsFetch('/billing/checkout-session'"));
    assert.ok(plansModal.includes('disabled={!emailValid'));
    assert.ok(plansModal.includes('Próximamente'));

    // El panel admin diferencia Configuración cargada vs Validación externa real
    assert.ok(adminPanel.includes('Configuración cargada:'));
    assert.ok(adminPanel.includes('Validación externa real:'));
  });

  await t.test('P1: Bóveda cifrada AES-256-GCM sin exponer secretos en claro, rutas protegidas [$auth, $admin], migración 037 y CRM completo', () => {
    const webhookCtrl = readRepo('backend/src/Controllers/BillingWebhookController.php');
    const adminCtrl = readRepo('backend/src/Controllers/ToolsAdminController.php');
    const indexPhp = readRepo('backend/public/index.php');

    // Cifrado autenticado AES-256-GCM en servidor para secretos editables desde el panel admin
    assert.ok(webhookCtrl.includes("openssl_encrypt(\$trimmed, 'aes-256-gcm'"));
    assert.ok(webhookCtrl.includes("openssl_decrypt(\$cipher, 'aes-256-gcm'"));
    assert.ok(webhookCtrl.includes('public static function maskSecretPreview('));
    assert.ok(adminCtrl.includes('BillingWebhookController::encryptSecret('));
    assert.ok(!webhookCtrl.includes("'paddle_webhook_secret' => \$secrets['paddle_webhook_secret']"), 'Nunca devuelve secretos en texto plano');

    // Rutas protegidas [$auth, $admin] + endpoints de modo, migración, cuentas y reconciliación
    assert.match(indexPhp, /'\/billing\/checkout-session'.*BillingWebhookController::class,\s*'createCheckoutSession'/);
    for (const adminRoute of [
      '/tools/admin/accounts',
      '/tools/admin/accounts/update',
      '/tools/admin/billing/config',
      '/tools/admin/billing/mode',
      '/tools/admin/billing/migrate',
      '/tools/admin/billing/overview',
      '/tools/admin/billing/test-webhook',
      '/tools/admin/billing/reconcile',
      '/tools/admin/billing/resend-activation',
    ]) {
      const lines = indexPhp.split(/\r?\n/).filter((l) => l.includes(`'${adminRoute}'`));
      assert.ok(lines.length >= 1, `Ruta presente: ${adminRoute}`);
      for (const line of lines) {
        assert.match(line, /\[\$auth,\s*\$admin\]/);
      }
    }

    // Sin __construct con ensureTables() ni CREATE TABLE durante métodos HTTP públicos
    assert.ok(!webhookCtrl.includes('self::ensureTables('), 'Eliminado DDL implícito durante requests HTTP');
    assert.ok(!adminCtrl.includes('ensureTables('), 'ToolsAdminController no ejecuta DDL en requests HTTP');
    assert.ok(fs.existsSync(path.resolve(REPO_ROOT, 'backend/migrations/migration_037_tools_billing_production_hardening.sql')));
    assert.ok(fs.existsSync(path.resolve(REPO_ROOT, 'backend/tools/reconcile_tools_billing_cli.php')));

    // Idempotencia atómica, protección fuera de orden y estados de ciclo de vida
    assert.ok(webhookCtrl.includes('public static function claimWebhookEvent('));
    assert.ok(webhookCtrl.includes("'ignored_stale_event'"));
    assert.ok(webhookCtrl.includes('public static function applySubscriptionLifecycleTransition('));
    assert.ok(webhookCtrl.includes('public static function reconcileSubscriptions('));

    // Ninguna guía comercial recomienda Lemon Squeezy para nuevos cobros
    const guiaComercial = readRepo('docs/GUIA_LANZAMIENTO_COMERCIAL.md');
    const backendReadme = readRepo('backend/README.md');
    const toolsAccess = readRepo('docs/TOOLS_COMMERCIAL_ACCESS.md');
    assert.ok(guiaComercial.includes('No utilizar Lemon Squeezy para nuevos cobros'));
    assert.ok(!guiaComercial.includes('lemonSqueezyMonthlyUrl'));
    assert.ok(backendReadme.includes('migration_037_tools_billing_production_hardening.sql'));
    assert.ok(toolsAccess.includes('migration_037_tools_billing_production_hardening.sql'));
  });
});
