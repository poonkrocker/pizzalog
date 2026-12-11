import { useMemo } from 'react';
import type { Product } from '@pizzalog/shared';

/**
 * Orden de la grilla de venta:
 *  1) "Pizza de la semana" siempre primera.
 *  2) Luego las más vendidas (últimos 30 días).
 *  3) Empate o sin datos: el orden manual del catálogo (sort_order).
 *
 * Para no reacomodar los botones en pleno servicio, el ranking se congela una
 * vez por día en este dispositivo: lo que cambie en las ventas se refleja
 * recién al día siguiente.
 */

const SNAPSHOT_KEY = 'pizzalog.pos.sold-snapshot';

export function isWeeklyPizza(p: Pick<Product, 'name'>): boolean {
  return /^pizza de la semana$/i.test(p.name.trim());
}

/** "Pizza Margarita" → "Margarita" (solo en categorías de pizzas). */
export function gridDisplayName(name: string, categoryName?: string): string {
  if (!categoryName || !/pizza/i.test(categoryName)) return name;
  if (isWeeklyPizza({ name })) return name;
  const stripped = name.replace(/^pizza\s+/i, '').trim();
  return stripped.length > 0 ? stripped : name;
}

function today(): string {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function loadSnapshot(day: string): Record<string, number> {
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { day?: string; sold?: Record<string, number> };
    return parsed.day === day && parsed.sold ? parsed.sold : {};
  } catch {
    return {};
  }
}

function saveSnapshot(day: string, sold: Record<string, number>): void {
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ day, sold }));
  } catch {
    /* sin almacenamiento: el orden igual funciona, solo no se congela */
  }
}

export function sortForSale(products: Product[], sold: Record<string, number>): Product[] {
  return [...products].sort((a, b) => {
    const wa = isWeeklyPizza(a) ? 0 : 1;
    const wb = isWeeklyPizza(b) ? 0 : 1;
    if (wa !== wb) return wa - wb;
    const ua = sold[String(a.id)] ?? 0;
    const ub = sold[String(b.id)] ?? 0;
    if (ua !== ub) return ub - ua;
    return a.sort_order - b.sort_order || a.id - b.id;
  });
}

export function useSaleOrder(products: Product[]): Product[] {
  return useMemo(() => {
    const day = today();
    const sold = loadSnapshot(day);
    let dirty = false;
    for (const p of products) {
      const key = String(p.id);
      if (sold[key] === undefined && typeof p.sold_30d === 'number') {
        sold[key] = p.sold_30d;
        dirty = true;
      }
    }
    if (dirty) saveSnapshot(day, sold);
    return sortForSale(products, sold);
  }, [products]);
}
