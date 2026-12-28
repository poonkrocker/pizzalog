import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Preferences } from '@capacitor/preferences';
import type { Business } from '@pizzalog/shared';
import { useApi, useAuth } from './auth';
import { useOnline } from './network';
import { config } from './config';

const CACHE_KEY = 'pizzalog_cached_business_full';

interface BusinessContextValue {
  business: Business | null;
  businessName: string;
  refresh: () => Promise<void>;
}

const BusinessContext = createContext<BusinessContextValue | null>(null);

export function BusinessProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const { user } = useAuth();
  const online = useOnline();
  const [business, setBusiness] = useState<Business | null>(null);

  // Cargar perfil cacheado al montar para uso offline inmediato
  useEffect(() => {
    void Preferences.get({ key: CACHE_KEY }).then(({ value }) => {
      if (!value) return;
      try {
        const parsed = JSON.parse(value) as Business;
        if (parsed && parsed.name) {
          setBusiness(parsed);
        }
      } catch {
        /* ignorar caché corrupta */
      }
    });
  }, []);

  const refresh = useCallback(async () => {
    if (!user || !online) return;
    try {
      const r = await api.business.get();
      if (r.business) {
        setBusiness(r.business);
        await Preferences.set({ key: CACHE_KEY, value: JSON.stringify(r.business) });
        try {
          localStorage.setItem('pizzalog_cached_business', JSON.stringify(r.business));
        } catch {
          /* sin localStorage */
        }
      }
    } catch {
      /* mantener caché */
    }
  }, [api, user, online]);

  useEffect(() => {
    if (!user) {
      setBusiness(null);
      return;
    }
    void refresh();
  }, [user, online, refresh]);

  const businessName = business?.name?.trim() || config.businessName || 'Mi Local';

  const value = useMemo<BusinessContextValue>(
    () => ({ business, businessName, refresh }),
    [business, businessName, refresh],
  );

  return <BusinessContext.Provider value={value}>{children}</BusinessContext.Provider>;
}

export function useBusiness(): BusinessContextValue {
  const ctx = useContext(BusinessContext);
  if (!ctx) {
    throw new Error('useBusiness debe usarse dentro de BusinessProvider');
  }
  return ctx;
}
