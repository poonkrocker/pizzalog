import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  type Category,
  type ComboSelection,
  type Product,
  type ProductVariant,
  type SaleInput,
} from '@pizzalog/shared';
import { useApi } from '@/lib/auth';
import { useOnline } from '@/lib/network';
import { useSync } from '@/offline/sync';
import { cacheCatalog, readCachedCatalog } from '@/offline/catalog';

export interface CartLine {
  key: string; // identifica la línea (producto, o producto+variante, o precio abierto)
  product: Product;
  variant?: ProductVariant;
  quantity: number;
  unitPrice: number;
  originalPrice?: number;
  discountPct?: number;
  label: string;
  note?: string;
  comboSelections?: ComboSelection[];
}

export interface CheckoutResult {
  outcome: 'online' | 'queued';
  saleId?: number;
  saleNumber?: number;
}

// Trae el catálogo: con red lo baja del backend y lo cachea; sin red (o si la
// bajada falla) lo lee del caché local.
export function useCatalog() {
  const api = useApi();
  const online = useOnline();
  return useQuery({
    queryKey: ['catalog', online],
    staleTime: 5 * 60 * 1000,
    gcTime: 30 * 60 * 1000,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<{ products: Product[]; categories: Category[] }> => {
      if (online) {
        try {
          const [p, c] = await Promise.all([api.products.list(), api.categories.list()]);
          const products = p.products.filter((x) => x.is_active === 1);
          await cacheCatalog(products, c.categories);
          return { products, categories: c.categories };
        } catch {
          return readCachedCatalog();
        }
      }
      return readCachedCatalog();
    },
  });
}

// Cobra una venta: si hay red la manda al backend; si está sin conexión (o el
// envío falla por red) la encola. Cualquier otro error (validación) se propaga.
export function useCheckout() {
  const api = useApi();
  const online = useOnline();
  const qc = useQueryClient();
  const { enqueueSale } = useSync();

  return async function checkout(input: SaleInput): Promise<CheckoutResult> {
    if (online) {
      try {
        const res = await api.sales.create(input);
        void qc.invalidateQueries({ queryKey: ['cash'] });
        void qc.invalidateQueries({ queryKey: ['kitchen'] });
        return { outcome: 'online', saleId: res.sale?.id, saleNumber: res.sale?.sale_number };
      } catch (err) {
        if (err instanceof ApiError && err.isOffline) {
          await enqueueSale(input);
          return { outcome: 'queued' };
        }
        throw err;
      }
    }
    await enqueueSale(input);
    return { outcome: 'queued' };
  };
}
