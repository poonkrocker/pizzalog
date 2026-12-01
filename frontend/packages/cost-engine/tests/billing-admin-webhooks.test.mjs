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

// Paridad algorítmica exacta con BillingWebhookController::verifyMercadoPagoSignature
function verifyMercadoPagoSignatureJs(dataId, requestId, signatureHeader, secret) {
  if (!secret.trim() || !signatureHeader.trim()) return false;
  let ts = null;
  let v1 = null;
  for (const part of signatureHeader.split(',')) {
    const [k, v] = part.trim().split('=');
    if (k === 'ts') ts = v;
    else if (k === 'v1') v1 = v;
  }
  if (!ts || !v1) return false;
  let manifest = '';
  if (dataId) manifest += `id:${dataId.toLowerCase()};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${ts};`;
  const computed = crypto.createHmac('sha256', secret.trim()).update(manifest).digest('hex');
  return v1.length === computed.length && crypto.timingSafeEqual(Buffer.from(v1), Buffer.from(computed));
}

test('Panel de Administración de Pagos & Webhooks (Paddle Internacional + Mercado Pago Nacional)', async (t) => {
  await t.test('1. Rutas de API protegen endpoints admin con [$auth, $admin] y exponen webhook Paddle + Mercado Pago', () => {
    const indexPhp = readRepo('backend/public/index.php');
    assert.match(indexPhp, /'\/billing\/checkout-config'.*BillingWebhookController::class,\s*'checkoutConfig'/);
    assert.match(indexPhp, /'\/billing\/webhook\/paddle'.*BillingWebhookController::class,\s*'paddle'/);
    assert.match(indexPhp, /'\/billing\/webhook\/mercadopago'.*BillingWebhookController::class,\s*'mercadoPago'/);
    assert.match(indexPhp, /'\/billing\/webhook\/lemonsqueezy'.*BillingWebhookController::class,\s*'lemonSqueezy'/);

    for (const adminRoute of [
      '/tools/admin/accounts',
      '/tools/admin/billing/config',
      '/tools/admin/billing/overview',
      '/tools/admin/billing/test-webhook',
      '/tools/admin/billing/resend-activation',
    ]) {
      const matchingLines = indexPhp.split(/\r?\n/).filter((l) => l.includes(`'${adminRoute}'`));
      assert.ok(matchingLines.length >= 1, `Debe existir la ruta ${adminRoute}`);
      for (const line of matchingLines) {
        assert.match(line, /\[\$auth,\s*\$admin\]/, `${adminRoute} debe exigir [$auth, $admin]`);
      }
    }
  });

  await t.test('2. Firma HMAC oficial de Paddle Billing v2 (ts;h1) y Mercado Pago (x-signature) validan y rechazan adulteración/replay', () => {
    const webhookCtrl = readRepo('backend/src/Controllers/BillingWebhookController.php');
    assert.ok(webhookCtrl.includes('public static function verifyPaddleSignature('));
    assert.ok(webhookCtrl.includes('public static function verifyMercadoPagoSignature('));
    assert.ok(webhookCtrl.includes('hash_equals($computed'));

    const body = JSON.stringify({ event_id: 'evt_01', event_type: 'transaction.completed', data: { id: 'txn_01' } });
    const paddleSecret = 'pdl_ntfset_test_secret_12345';
    const now = 1764600000;
    const validH1 = crypto.createHmac('sha256', paddleSecret).update(`${now}:${body}`).digest('hex');

    assert.equal(verifyPaddleSignatureJs(body, `ts=${now};h1=${validH1}`, paddleSecret, now), true);
    assert.equal(verifyPaddleSignatureJs(body, `ts=${now};h1=deadbeef;h1=${validH1}`, paddleSecret, now), true, 'Soporta rotación con múltiples h1');
    assert.equal(verifyPaddleSignatureJs(`${body} `, `ts=${now};h1=${validH1}`, paddleSecret, now), false, 'Rechaza cuerpo adulterado');
    assert.equal(verifyPaddleSignatureJs(body, `ts=${now - 900};h1=${validH1}`, paddleSecret, now), false, 'Rechaza replay fuera de ventana');

    const mpSecret = 'mp_wh_secret_98765';
    const mpTs = '1764600010';
    const mpReq = 'req-abc-123';
    const mpDataId = 'PREAPPROVAL_9988';
    const mpManifest = `id:${mpDataId.toLowerCase()};request-id:${mpReq};ts:${mpTs};`;
    const mpV1 = crypto.createHmac('sha256', mpSecret).update(mpManifest).digest('hex');

    assert.equal(verifyMercadoPagoSignatureJs(mpDataId, mpReq, `ts=${mpTs},v1=${mpV1}`, mpSecret), true);
    assert.equal(verifyMercadoPagoSignatureJs('OTRO_ID', mpReq, `ts=${mpTs},v1=${mpV1}`, mpSecret), false);
  });

  await t.test('3. Seguridad de secretos: checkoutConfig nunca expone claves privadas y Admin enmascara secretos', () => {
    const webhookCtrl = readRepo('backend/src/Controllers/BillingWebhookController.php');
    const adminCtrl = readRepo('backend/src/Controllers/ToolsAdminController.php');

    // Extraer el cuerpo de checkoutConfig()
    const startIdx = webhookCtrl.indexOf('public function checkoutConfig(');
    const endIdx = webhookCtrl.indexOf('public static function verifyPaddleSignature(', startIdx);
    const checkoutConfigBody = webhookCtrl.slice(startIdx, endIdx);

    assert.ok(!checkoutConfigBody.includes('paddle_webhook_secret'), 'checkoutConfig jamás debe devolver paddle_webhook_secret');
    assert.ok(!checkoutConfigBody.includes('paddle_api_key'), 'checkoutConfig jamás debe devolver paddle_api_key');
    assert.ok(!checkoutConfigBody.includes('mercadopago_access_token'), 'checkoutConfig jamás debe devolver mercadopago_access_token');
    assert.ok(!checkoutConfigBody.includes('mercadopago_webhook_secret'), 'checkoutConfig jamás debe devolver mercadopago_webhook_secret');

    assert.ok(adminCtrl.includes('private static function maskSecret('));
    assert.ok(adminCtrl.includes("'paddle_webhook_secret_masked' => self::maskSecret("));
    assert.ok(adminCtrl.includes("'mercadopago_access_token_masked' => self::maskSecret("));
    assert.doesNotMatch(adminCtrl, /error_log\([^;]*(webhook_secret|access_token|api_key)/i);
  });

  await t.test('4. Vinculación Checkout <-> Webhook en frontend: CommercialPlansModal (Paddle + MP), ToolsBillingAdminPanel y ruta ?admin=billing', () => {
    const plansModal = readRepo('frontend/apps/tools/src/CommercialPlansModal.tsx');
    const adminPanel = readRepo('frontend/apps/tools/src/ToolsBillingAdminPanel.tsx');
    const authGate = readRepo('frontend/apps/tools/src/ToolsAuthGate.tsx');

    // CommercialPlansModal usa Paddle para internacional y Mercado Pago para nacional, enviando email/plan
    assert.ok(plansModal.includes("toolsFetch('/billing/checkout-config')"));
    assert.ok(plansModal.includes('cdn.paddle.com/paddle/v2/paddle.js'));
    assert.ok(plansModal.includes('window.Paddle.Checkout.open'));
    assert.ok(plansModal.includes('tools_email: cleanEmail'));
    assert.ok(plansModal.includes('external_reference='));
    assert.ok(plansModal.includes('Mercado Pago'));

    // ToolsBillingAdminPanel incluye las 4 secciones clave y extractor automático de preapproval_plan_id
    assert.ok(adminPanel.includes('/tools/admin/billing/config'));
    assert.ok(adminPanel.includes('/tools/admin/billing/overview'));
    assert.ok(adminPanel.includes('/tools/admin/billing/test-webhook'));
    assert.ok(adminPanel.includes('/tools/admin/billing/resend-activation'));
    assert.ok(adminPanel.includes('preapproval_plan_id='));

    // Acceso desde ?admin=billing en ToolsAuthGate
    assert.ok(authGate.includes("params.get('admin') === 'billing'") || authGate.includes(".get('admin') === 'billing'"));
    assert.ok(authGate.includes('<ToolsBillingAdminPanel'));
  });
});
