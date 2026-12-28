import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Order, OrderStatus } from '@pizzalog/shared';
import { useApi } from '@/lib/auth';

export function useOrders(status?: string) {
  const api = useApi();
  return useQuery({
    queryKey: ['orders', status ?? 'all'],
    queryFn: () =>
      api.orders
        .list({ ...(status ? { status } : {}), limit: 120 })
        .then((r) => r.orders),
    refetchInterval: 12000,
  });
}

export function useDrivers() {
  const api = useApi();
  return useQuery({
    queryKey: ['drivers'],
    queryFn: () => api.drivers.list().then((r) => r.drivers),
    staleTime: 5 * 60 * 1000,
  });
}

export function useUpdateOrderStatus() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: number; status: OrderStatus }) =>
      api.orders.updateStatus(input.id, input.status),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useAssignDriver() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: number; driverId: number | null }) =>
      api.orders.assignDriver(input.id, input.driverId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
    },
  });
}

export function useCompleteOrder() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: number; paymentMethod?: string }) =>
      api.orders.complete(input.id, input.paymentMethod),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['cash'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useCancelOrder() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.orders.cancel(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useCreateOrder() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (
      data: Omit<Partial<Order>, 'items'> & {
        items: Array<{ product_id: number; quantity: number; unit_price?: number; notes?: string }>;
        send_to_kitchen?: boolean;
      },
    ) => api.orders.create(data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['orders'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}
