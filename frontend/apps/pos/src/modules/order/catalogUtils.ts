import type { Category, Product, ProductVariant } from '@pizzalog/shared';

export function isFoodExtrasCategoryName(name: string): boolean {
  if (!name) return false;
  const n = name.trim().toLowerCase();
  if (/costo|recargo|comisi[oó]n|env[ií]o|flete|delivery|propina|tarifa|diferencia|inter[eé]s|tarjeta|financier/i.test(n)) {
    return false;
  }
  return /^(🧀\s*)?(extras?|agregados?|toppings?)(\s+.*)?$/i.test(n);
}

export function isOperationalFeeOrSurcharge(productName: string): boolean {
  if (!productName) return false;
  return /env[ií]o|flete|delivery|rappi|pedidosya|uber|comisi[oó]n|inter[eé]s|recargo|propina|descuento|tarjeta|\btc\b|ajuste|diferencia|costo/i.test(
    productName.trim(),
  );
}

export function isProductUnavailable(p: Product): boolean {
  if (p.is_available === 0) return true;
  if (p.track_stock === 1) {
    const qty = p.stock_quantity ?? p.stock;
    if (typeof qty === 'number' && qty <= 0) return true;
  }
  return false;
}

export function pickDefaultVariant(product: Product): ProductVariant | undefined {
  const variants = (product.variants ?? []).filter((v) => v.is_active === 1);
  return (
    variants.find((v) => !/vegan/i.test(v.label) && /com[uú]n|clasic|tradicional/i.test(v.label)) ??
    variants.find((v) => !/vegan/i.test(v.label)) ??
    variants[0]
  );
}

export function partitionCatalog(
  allProducts: Product[],
  allCategories: Category[],
  salonOnly = false,
) {
  const scoped = salonOnly
    ? allProducts.filter((p) => p.show_in_salon !== 0)
    : allProducts;

  const extraCatIds = new Set<number>();
  for (const c of allCategories) {
    if (isFoodExtrasCategoryName(c.name)) extraCatIds.add(c.id);
  }

  const extraProducts = scoped.filter(
    (p) =>
      p.is_active === 1 &&
      p.is_open_price !== 1 &&
      !isOperationalFeeOrSurcharge(p.name) &&
      ((p.category_id !== null && extraCatIds.has(p.category_id)) || (p as any).is_extra === 1),
  );

  const categories = allCategories.filter((c) => !extraCatIds.has(c.id));
  const products = scoped.filter((p) => p.category_id === null || !extraCatIds.has(p.category_id));
  const hasUncategorized = products.some((p) => p.category_id === null);

  return {
    extraCatIds,
    extraProducts,
    categories,
    products,
    hasUncategorized,
  };
}

export function canProductTakeExtras(
  p: Product,
  allCategories: Category[],
  extraCatIds: Set<number>,
  extraProducts: Product[],
): boolean {
  if (extraProducts.length === 0) return false;
  if (p.is_combo === 1) return false;
  if (p.category_id !== null && extraCatIds.has(p.category_id)) return false;

  const cat = allCategories.find((c) => c.id === p.category_id);
  const catName = (cat?.name ?? '').toLowerCase();
  const prodName = p.name.toLowerCase();

  const extrasCategories = allCategories.filter((c) => isFoodExtrasCategoryName(c.name));
  const explicitTargets = new Set<number>();
  let hasExplicitTargets = false;
  for (const ec of extrasCategories) {
    const targets = (ec as any).target_category_ids;
    if (targets) {
      hasExplicitTargets = true;
      const arr = Array.isArray(targets)
        ? targets
        : String(targets)
            .split(',')
            .map((x) => parseInt(x.trim(), 10))
            .filter(Boolean);
      arr.forEach((id: number) => explicitTargets.add(id));
    }
  }

  if (hasExplicitTargets && p.category_id !== null) {
    return explicitTargets.has(p.category_id);
  }

  if (cat && (cat as any).allows_extras === 1) return true;

  if (
    catName.includes('cerve') ||
    catName.includes('bebida') ||
    catName.includes('gaseosa') ||
    catName.includes('postre') ||
    catName.includes('helad') ||
    catName.includes('cafe') ||
    prodName.includes('cerve') ||
    prodName.includes('gaseosa') ||
    prodName.includes('coca') ||
    prodName.includes('postre')
  ) {
    return false;
  }

  const n = `${catName} ${prodName}`;
  return (
    n.includes('pizza') ||
    n.includes('entrada') ||
    n.includes('sangu') ||
    n.includes('sandw') ||
    n.includes('burg') ||
    n.includes('hamburg') ||
    n.includes('lomito') ||
    n.includes('calzone')
  );
}

/**
 * Filtra únicamente productos aptos para Mitad y Mitad:
 * 1) Si el negocio marcó productos con `is_combinable === 1`, usa solo esos.
 * 2) Caso contrario (catálogo aún sin flag), usa solo productos activos con precio > 0
 *    que pertenezcan a una categoría de pizzas (excluyendo bebidas, cervezas, postres, extras).
 */
export function filterCombinablePizzas(products: Product[], categories: Category[] = []): Product[] {
  const active = products.filter((p) => p.is_active === 1 && p.is_open_price !== 1 && p.is_combo !== 1);
  const explicit = active.filter((p) => p.is_combinable === 1);
  if (explicit.length > 0) {
    return explicit;
  }

  const pizzaCatIds = new Set<number>();
  for (const c of categories) {
    const n = c.name.trim().toLowerCase();
    if (/pizza/i.test(n) && !/extra|agregad|topping|bebida|cerveza|postre|empanada/i.test(n)) {
      pizzaCatIds.add(c.id);
    }
  }

  if (pizzaCatIds.size > 0) {
    return active.filter((p) => p.price > 0 && p.category_id !== null && pizzaCatIds.has(p.category_id));
  }

  return active.filter(
    (p) =>
      p.price > 0 &&
      /pizza/i.test(p.name) &&
      !/bebida|cerveza|gaseosa|coca|agua|postre|empanada/i.test(p.name),
  );
}

