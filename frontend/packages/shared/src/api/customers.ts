import type { ApiClient } from './client';
import type {
  Customer,
  CustomerInsightsResponse,
  CustomerInsightsSort,
  CustomerReconcileAction,
  CustomerReconcileApplyResponse,
  CustomerReconcilePreviewResponse,
  CustomerSortOption,
  UnifiedCustomersResponse,
} from '../types';

function toQuery(params: Record<string, string | number | undefined | null>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      qs.set(k, String(v));
    }
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

export function customersApi(client: ApiClient) {
  return {
    list: (q?: string, sort?: CustomerSortOption) =>
      client.get<{ customers: Customer[] }>(`/customers${toQuery({ q, sort })}`),
    get: (id: number) => client.get<{ customer: Customer }>(`/customers/${id}`),
    create: (data: Partial<Customer>) =>
      client.post<{ customer: Customer }>('/customers', data),
    update: (id: number, data: Partial<Customer>) =>
      client.put<{ customer: Customer }>(`/customers/${id}`, data),
    remove: (id: number) => client.delete<{ deleted: boolean }>(`/customers/${id}`),
    unified: (params?: { q?: string; sort?: CustomerSortOption }) =>
      client.get<UnifiedCustomersResponse>(
        `/customers/unified${toQuery({ q: params?.q, sort: params?.sort })}`,
      ),
    insights: (params?: {
      min_orders?: number;
      segment?: string;
      q?: string;
      sort?: CustomerInsightsSort;
    }) =>
      client.get<CustomerInsightsResponse>(
        `/customers/insights${toQuery({
          min_orders: params?.min_orders,
          segment: params?.segment,
          q: params?.q,
          sort: params?.sort,
        })}`,
      ),
    reconcilePreview: (deepseekApiKey?: string) =>
      client.post<CustomerReconcilePreviewResponse>(
        '/customers/reconcile/preview',
        deepseekApiKey?.trim() ? { deepseek_api_key: deepseekApiKey.trim() } : {},
      ),
    reconcileApply: (actions: CustomerReconcileAction[]) =>
      client.post<CustomerReconcileApplyResponse>('/customers/reconcile/apply', { actions }),
  };
}

