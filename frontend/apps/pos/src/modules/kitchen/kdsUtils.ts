import type { KitchenRound } from '@pizzalog/shared';

export type KdsStation = 'all' | 'kitchen' | 'bar';
export type KdsChannel = 'mesa' | 'llevar' | 'delivery' | 'web' | 'mostrador';

const BAR_KEYWORDS = [
  'coca',
  'sprite',
  'fanta',
  'pepsi',
  '7up',
  'mirinda',
  'schweppes',
  'passo',
  'agua',
  'aquarius',
  'levite',
  'bonaqua',
  'soda',
  'gaseosa',
  'jugo',
  'limonada',
  'bebida',
  'cerveza',
  'birra',
  'porron',
  'lata',
  'quilmes',
  'brahma',
  'stella',
  'heineken',
  'patagonia',
  'ipa',
  'vino',
  'malbec',
  'fernet',
  'campari',
  'aperol',
  'vermut',
  'gancia',
  'gin',
  'trago',
  'cafe',
  'cortado',
];

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/** Clasifica un ítem como Barra/Bebidas o Cocina/Horno según palabras clave gastronómicas. */
export function isBarItem(itemName: string): boolean {
  const n = normalizeText(itemName);
  return BAR_KEYWORDS.some((kw) => n.includes(kw));
}

/** Filtra comandas e ítems según estación seleccionada (Todas / Cocina / Barra). */
export function filterRoundsByStation(rounds: KitchenRound[], station: KdsStation): KitchenRound[] {
  if (station === 'all') return rounds;
  const result: KitchenRound[] = [];
  for (const r of rounds) {
    const filteredItems = r.items.filter((it) =>
      station === 'bar' ? isBarItem(it.name) : !isBarItem(it.name),
    );
    if (filteredItems.length > 0) {
      result.push({ ...r, items: filteredItems });
    }
  }
  return result;
}

export interface AllDayItem {
  name: string;
  qty: number;
}

/** Resumen "All-Day" para el pizzero: suma ítems pendientes o en preparación en todas las comandas visibles. */
export function buildAllDaySummary(rounds: KitchenRound[]): AllDayItem[] {
  const map = new Map<string, AllDayItem>();
  for (const r of rounds) {
    if (r.status !== 'pending' && r.status !== 'preparing') continue;
    for (const it of r.items) {
      const key = normalizeText(it.name.trim());
      if (!key) continue;
      const existing = map.get(key);
      if (existing) {
        existing.qty += it.qty;
      } else {
        map.set(key, { name: it.name.trim(), qty: it.qty });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name));
}

export interface KdsChannelBadge {
  channel: KdsChannel;
  badge: string;
  bg: string;
  color: string;
}

/** Detecta el canal de la comanda por su etiqueta para mostrar un badge de color inequívoco. */
export function detectKdsChannel(tablesLabel?: string | null): KdsChannelBadge {
  const raw = (tablesLabel ?? '').trim();
  const norm = normalizeText(raw);
  if (norm.includes('web') || raw.includes('🌐')) {
    return { channel: 'web', badge: '🌐 WEB', bg: '#f3e8ff', color: '#7e22ce' };
  }
  if (norm.includes('delivery') || raw.includes('🛵')) {
    return { channel: 'delivery', badge: '🛵 DELIVERY', bg: '#fef3c7', color: '#b45309' };
  }
  if (norm.includes('llevar') || norm.includes('take') || raw.includes('🛍')) {
    return { channel: 'llevar', badge: '🛍️ LLEVAR', bg: '#e0f2fe', color: '#0369a1' };
  }
  if (
    norm.includes('mesa') ||
    norm.includes('salon') ||
    raw.includes('🍽') ||
    /^m\d+/i.test(norm) ||
    /^\d+(\+\d+)*$/.test(norm.replace(/\s*✓$/, ''))
  ) {
    return { channel: 'mesa', badge: '🍽️ MESA', bg: '#dcfce7', color: '#15803d' };
  }
  return { channel: 'mostrador', badge: '🧾 MOSTRADOR', bg: '#f3f4f6', color: '#4b5563' };
}
