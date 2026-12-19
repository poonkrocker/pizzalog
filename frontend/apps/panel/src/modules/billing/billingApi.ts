import { config } from '../../lib/config';

export interface BillingUser {
  id: number;
  business_id: number;
  name: string;
  username: string | null;
  email: string | null;
  role: string;
}

export interface BillingSessionResponse {
  user: BillingUser;
  csrf_token: string;
  expires_at: string;
  confirmation_methods: Array<'password' | 'pin' | 'totp'>;
}

export interface BillingConfig {
  environment: 'homo' | 'prod';
  prod_allowed: boolean;
  dry_run_default: boolean;
  pto_vta: number;
  cbte_tipo: number;
  cuit_masked: string;
  certificates_ready: boolean;
  seed_operation_ids: string[];
  loyverse_hook_enabled: boolean;
  grouping_modes: Array<'diario' | 'mensual' | 'por_operacion'>;
}

export interface BillingRow {
  line: number;
  operation_id: string;
  date_raw: string;
  date_iso: string;
  date_ymd: string;
  date_ym: string;
  date_arca: string;
  status: string;
  operation_type: string;
  gross_cents: number;
  fee_cents: number;
  net_cents: number;
  gross_formatted: string;
  fee_formatted: string;
  net_formatted: string;
  description: string;
  payment_method: string;
  selected?: boolean;
  exclusion_reason?: string | null;
}

export interface BillingGroup {
  group_key: string;
  cbte_fch: string;
  cbte_tipo: number;
  pto_vta: number;
  period_start: string;
  period_end: string;
  operation_count: number;
  gross_cents: number;
  fee_cents: number;
  net_cents: number;
  gross_formatted: string;
  fee_formatted: string;
  net_formatted: string;
  operation_ids: string[];
}

export interface BillingPreviewSummary {
  group_count: number;
  operation_count: number;
  eligible_total_count: number;
  total_gross_cents: number;
  total_fee_cents: number;
  total_net_cents: number;
  total_gross_formatted: string;
  total_fee_formatted: string;
  total_net_formatted: string;
  excluded_account_fund_count: number;
  excluded_account_fund_cents: number;
  excluded_already_billed_count: number;
  excluded_already_billed_cents: number;
  excluded_other_count: number;
  excluded_manual_count: number;
}

export interface BillingPreview {
  batch_hash: string;
  source_filename: string;
  source_file_sha256: string;
  grouping_mode: 'diario' | 'mensual' | 'por_operacion';
  environment: 'homo' | 'prod';
  dry_run: boolean;
  pto_vta: number;
  cbte_tipo: number;
  period_start: string | null;
  period_end: string | null;
  summary: BillingPreviewSummary;
  groups: BillingGroup[];
  eligible_rows: BillingRow[];
  excluded: {
    account_fund: BillingRow[];
    already_billed: BillingRow[];
    other: BillingRow[];
    manual: BillingRow[];
  };
  warnings: Array<{ line: number; message: string }>;
  total_rows_read: number;
  duplicate_batch_exists: boolean;
  existing_batch: {
    id: number;
    batch_hash: string;
    status: string;
    created_at: string;
  } | null;
}

export interface BillingBatchItem {
  id: number;
  group_key: string;
  cbte_tipo: number;
  pto_vta: number;
  cbte_nro: number | null;
  cbte_fch: string;
  gross_cents: number;
  net_cents: number;
  gross_formatted: string;
  net_formatted: string;
  cae: string | null;
  cae_fch_vto: string | null;
  operation_ids: string[];
  status: string;
  error_message: string | null;
}

export interface BillingBatchRecord {
  id: number;
  batch_hash: string;
  source_filename: string;
  period_start: string | null;
  period_end: string | null;
  grouping_mode: string;
  environment: 'homo' | 'prod';
  dry_run: boolean;
  status: string;
  group_count: number;
  operation_count: number;
  excluded_account_fund_count: number;
  excluded_already_billed_count: number;
  total_gross_formatted: string;
  total_net_formatted: string;
  confirmation_method: string | null;
  confirmed_at: string | null;
  emitted_at: string | null;
  loyverse_hook_status: string;
  created_at: string;
  items?: BillingBatchItem[];
}

export class BillingApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'BillingApiError';
    this.status = status;
  }
}

let currentCsrfToken = '';

export function setBillingCsrfToken(token: string): void {
  currentCsrfToken = token;
}

function apiBase(): string {
  return config.apiUrl.replace(/\/+$/, '');
}

async function billingRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (method !== 'GET' && currentCsrfToken) {
    headers['X-CSRF-Token'] = currentCsrfToken;
  }

  let res: Response;
  try {
    res = await fetch(`${apiBase()}${path}`, {
      method,
      credentials: 'include', // Envía siempre la cookie HttpOnly de sesión
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new BillingApiError('No se pudo conectar con el servidor de facturación.', 0);
  }

  let payload: Record<string, unknown>;
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new BillingApiError(`Respuesta inválida del servidor (${res.status})`, res.status);
  }

  if (payload['ok'] === false) {
    throw new BillingApiError(String(payload['error'] ?? 'Error de facturación'), res.status);
  }
  if (!res.ok) {
    throw new BillingApiError(`Error HTTP ${res.status}`, res.status);
  }

  return (payload['data'] ?? null) as T;
}

export const billingApi = {
  login(username: string, password: string): Promise<BillingSessionResponse> {
    return billingRequest<BillingSessionResponse>('POST', '/api/billing/auth/login', {
      username,
      password,
    }).then((data) => {
      setBillingCsrfToken(data.csrf_token);
      return data;
    });
  },

  me(): Promise<BillingSessionResponse> {
    return billingRequest<BillingSessionResponse>('GET', '/api/billing/auth/me').then((data) => {
      setBillingCsrfToken(data.csrf_token);
      return data;
    });
  },

  logout(): Promise<{ logged_out: boolean }> {
    return billingRequest<{ logged_out: boolean }>('POST', '/api/billing/auth/logout', {}).finally(() => {
      setBillingCsrfToken('');
    });
  },

  getConfig(): Promise<BillingConfig> {
    return billingRequest<BillingConfig>('GET', '/api/billing/config');
  },

  preview(params: {
    csv_content: string;
    filename: string;
    grouping_mode: 'diario' | 'mensual' | 'por_operacion';
    dry_run: boolean;
    environment?: 'homo' | 'prod';
    excluded_operation_ids: string[];
  }): Promise<BillingPreview> {
    return billingRequest<BillingPreview>('POST', '/api/billing/preview', params);
  },

  emit(params: {
    csv_content: string;
    filename: string;
    grouping_mode: 'diario' | 'mensual' | 'por_operacion';
    dry_run: boolean;
    environment?: 'homo' | 'prod';
    excluded_operation_ids: string[];
    confirmed_batch_hash: string;
    confirmation_method: 'password' | 'pin' | 'totp';
    confirmation_secret: string;
  }): Promise<{ batch: BillingBatchRecord }> {
    return billingRequest<{ batch: BillingBatchRecord }>('POST', '/api/billing/emit', params);
  },

  listBatches(limit = 30): Promise<{ batches: BillingBatchRecord[] }> {
    return billingRequest<{ batches: BillingBatchRecord[] }>('GET', `/api/billing/batches?limit=${limit}`);
  },

  getBatch(id: number): Promise<{ batch: BillingBatchRecord }> {
    return billingRequest<{ batch: BillingBatchRecord }>('GET', `/api/billing/batches/${id}`);
  },

  exportUrl(id: number, format: 'csv' | 'json'): string {
    return `${apiBase()}/api/billing/batches/${id}/export?format=${format}`;
  },
};
