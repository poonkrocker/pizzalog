import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CloseSplit, PaymentSlice, RoundItemInput, SplitOffItemInput } from '@pizzalog/shared';
import { useApi } from '@/lib/auth';

// Plano en vivo: se refresca solo para reflejar mesas que se ocupan o liberan.
export function useFloor() {
  const api = useApi();
  return useQuery({
    queryKey: ['floor'],
    queryFn: () => api.tables.floor().then((r) => r.areas),
    refetchInterval: 15000,
  });
}

export function useSession(id: number | null) {
  const api = useApi();
  return useQuery({
    queryKey: ['session', id],
    queryFn: () => api.tables.session(id as number).then((r) => r.session),
    enabled: id !== null,
    refetchInterval: 10000,
  });
}

export function useOpenSession() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { tableIds: number[]; label?: string; partySize?: number; note?: string }) =>
      api.tables.openSession(input.tableIds, {
        label: input.label,
        party_size: input.partySize,
        note: input.note,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['floor'] });
      qc.invalidateQueries({ queryKey: ['open-sessions'] });
    },
  });
}

// Cuentas abiertas (para listar las de cada barra).
export function useOpenSessions() {
  const api = useApi();
  return useQuery({
    queryKey: ['open-sessions'],
    queryFn: () => api.tables.openSessions().then((r) => r.sessions),
    refetchInterval: 15000,
  });
}

export function useAddRound() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { sessionId: number; items: RoundItemInput[]; note?: string }) =>
      api.tables.addRound(input.sessionId, input.items, input.note),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.sessionId] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useRequestBill() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: number) => api.tables.requestBill(sessionId),
    onSuccess: (_d, sessionId) => {
      void qc.invalidateQueries({ queryKey: ['session', sessionId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
    },
  });
}

export function useCloseSession() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      sessionId: number;
      payment_method: string;
      splits?: CloseSplit[];
      payments?: PaymentSlice[];
      discount?: number;
      surcharge?: number;
      cash_session_id?: number | null;
      note?: string;
    }) =>
      api.tables.close(input.sessionId, {
        payment_method: input.payment_method,
        splits: input.splits,
        payments: input.payments,
        discount: input.discount,
        surcharge: input.surcharge,
        cash_session_id: input.cash_session_id,
        note: input.note,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['cash'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useSplitOff() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { sessionId: number; items: SplitOffItemInput[] }) =>
      api.tables.splitOff(input.sessionId, input.items),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.sessionId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useCancelSession() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: number) => api.tables.cancel(sessionId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['cash'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useDiscountSessionItem() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      sessionId: number;
      itemId: number;
      discount_pct?: number;
      discount_amount?: number;
    }) =>
      api.tables.discountItem(input.sessionId, input.itemId, {
        discount_pct: input.discount_pct,
        discount_amount: input.discount_amount,
      }),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.sessionId] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
    },
  });
}

export function useCancelItem() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { sessionId: number; itemId: number }) =>
      api.tables.cancelItem(input.sessionId, input.itemId),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.sessionId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useSetTables() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { sessionId: number; tableIds: number[] }) =>
      api.tables.setTables(input.sessionId, input.tableIds),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.sessionId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
    },
  });
}

export function useMergeSessions() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { targetId: number; sourceId: number }) =>
      api.tables.merge(input.targetId, input.sourceId),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.targetId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });
}

export function useUpdateSession() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      sessionId: number;
      label?: string | null;
      party_size?: number | null;
      note?: string | null;
    }) =>
      api.tables.updateSession(input.sessionId, {
        label: input.label,
        party_size: input.party_size,
        note: input.note,
      }),
    onSuccess: (_d, vars) => {
      void qc.invalidateQueries({ queryKey: ['session', vars.sessionId] });
      void qc.invalidateQueries({ queryKey: ['floor'] });
      void qc.invalidateQueries({ queryKey: ['open-sessions'] });
    },
  });
}
