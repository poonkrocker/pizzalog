import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Customer,
  CustomerInsightsSort,
  CustomerReconcileAction,
  CustomerSortOption,
} from '@pizzalog/shared';
import { useApi } from '@/lib/auth';

export function useCustomers(q: string, sort: CustomerSortOption = 'name_asc') {
  const api = useApi();
  return useQuery({
    queryKey: ['customers', 'original', q, sort],
    queryFn: () => api.customers.list(q || undefined, sort).then((r) => r.customers),
  });
}

export function useUnifiedCustomers(q: string, sort: CustomerSortOption = 'name_asc') {
  const api = useApi();
  return useQuery({
    queryKey: ['customers', 'unified', q, sort],
    queryFn: () => api.customers.unified({ q: q || undefined, sort }),
  });
}

export function useCustomerInsights(params: {
  q?: string;
  segment?: string;
  minOrders?: number;
  sort?: CustomerInsightsSort;
}) {
  const api = useApi();
  return useQuery({
    queryKey: ['customers', 'insights', params],
    queryFn: () =>
      api.customers.insights({
        q: params.q || undefined,
        segment: params.segment && params.segment !== 'all' ? params.segment : undefined,
        min_orders: params.minOrders,
        sort: params.sort ?? 'orders_desc',
      }),
  });
}

export function useSaveCustomer() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: number; data: Partial<Customer> }) =>
      input.id ? api.customers.update(input.id, input.data) : api.customers.create(input.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['customers'] }),
  });
}

export function useDeleteCustomer() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.customers.remove(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['customers'] }),
  });
}

export function useReconcilePreview() {
  const api = useApi();
  return useMutation({
    mutationFn: (deepseekApiKey?: string) => api.customers.reconcilePreview(deepseekApiKey),
  });
}

export function useReconcileApply() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (actions: CustomerReconcileAction[]) => api.customers.reconcileApply(actions),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['customers'] }),
  });
}

