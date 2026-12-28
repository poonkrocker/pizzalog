import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Outbox, type OutboxItem, type SaleInput } from '@pizzalog/shared';
import { useApi } from '@/lib/auth';
import { useOnline } from '@/lib/network';
import { DexieOutboxStorage } from './outboxStorage';

const outbox = new Outbox(new DexieOutboxStorage());

interface SyncContextValue {
  items: OutboxItem<SaleInput>[];
  pendingCount: number;
  failedCount: number;
  isFlushing: boolean;
  enqueueSale: (sale: SaleInput) => Promise<void>;
  flushNow: (includeFailed?: boolean) => Promise<void>;
  retryItem: (id: string) => Promise<{ ok: boolean; error?: string }>;
  discardItem: (id: string) => Promise<void>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export function SyncProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const online = useOnline();
  const [items, setItems] = useState<OutboxItem<SaleInput>[]>([]);
  const [isFlushing, setIsFlushing] = useState(false);
  const flushing = useRef(false);

  const refresh = useCallback(async () => {
    const all = (await outbox.all()) as OutboxItem<SaleInput>[];
    setItems(all);
  }, []);

  // Vacía la cola: reenvía cada venta pendiente. Idempotente por client_uuid,
  // así que reintentar nunca duplica. El guard evita solapamientos.
  const flushNow = useCallback(
    async (includeFailed = false) => {
      if (flushing.current) return;
      flushing.current = true;
      setIsFlushing(true);
      try {
        await outbox.flush(
          async (item) => {
            await api.sales.create(item.payload as SaleInput);
          },
          { includeFailed },
        );
      } finally {
        flushing.current = false;
        setIsFlushing(false);
        await refresh();
      }
    },
    [api, refresh],
  );

  const retryItem = useCallback(
    async (id: string) => {
      const res = await outbox.retryOne(id, async (item) => {
        await api.sales.create(item.payload as SaleInput);
      });
      await refresh();
      return res;
    },
    [api, refresh],
  );

  const discardItem = useCallback(
    async (id: string) => {
      await outbox.remove(id);
      await refresh();
    },
    [refresh],
  );

  const enqueueSale = useCallback(
    async (sale: SaleInput) => {
      await outbox.enqueue('sale', sale.client_uuid, sale);
      await refresh();
    },
    [refresh],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Al recuperar conexión, intentar enviar lo pendiente (no los rechazados 4xx).
  useEffect(() => {
    if (online) void flushNow(false);
  }, [online, flushNow]);

  const pendingCount = items.filter((i) => i.status !== 'failed').length;
  const failedCount = items.filter((i) => i.status === 'failed').length;

  return (
    <SyncContext.Provider
      value={{
        items,
        pendingCount,
        failedCount,
        isFlushing,
        enqueueSale,
        flushNow,
        retryItem,
        discardItem,
      }}
    >
      {children}
    </SyncContext.Provider>
  );
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync debe usarse dentro de SyncProvider');
  }
  return ctx;
}
