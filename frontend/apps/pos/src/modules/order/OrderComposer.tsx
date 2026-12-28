import { useEffect, useMemo, useState } from 'react';
import { formatARS, uuid, type Category, type ComboSelection, type Product, type ProductVariant } from '@pizzalog/shared';
import type { CartLine } from '@/modules/sale/hooks';
import { ProductGrid } from '@/modules/sale/ProductGrid';
import { VariantPicker } from '@/modules/sale/VariantPicker';
import { PriceKeypad } from '@/modules/sale/PriceKeypad';
import { HalfHalfModal } from '@/modules/sale/HalfHalfModal';
import { CategoryIcon } from '@/assets/icons/CategoryIcon';
import { ComboPickerModal } from './ComboPickerModal';
import {
  canProductTakeExtras,
  isProductUnavailable,
  partitionCatalog,
  pickDefaultVariant,
} from './catalogUtils';
import { useToast } from '@/ui/Feedback';

interface Props {
  allProducts: Product[];
  allCategories: Category[];
  lines: CartLine[];
  salonOnly?: boolean;
  onAddLine: (line: CartLine) => void;
  onAttachExtra?: (lineKey: string, extra: Product) => void;
  compact?: boolean;
}

/**
 * Motor unificado de armado de pedidos (compartido por Venta Mostrador/Delivery y Salón/Comandas).
 * Incluye: buscador instantáneo, categorías, Mitad y Mitad, Combos, Variantes, Extras y Precio Abierto.
 */
export function OrderComposer({
  allProducts,
  allCategories,
  lines,
  salonOnly = false,
  onAddLine,
  onAttachExtra,
  compact = false,
}: Props) {
  const { notify } = useToast();

  const { extraCatIds, extraProducts, categories, products, hasUncategorized } = useMemo(
    () => partitionCatalog(allProducts, allCategories, salonOnly),
    [allProducts, allCategories, salonOnly],
  );

  const [activeTab, setActiveTab] = useState('');
  const [search, setSearch] = useState('');
  const [variantFor, setVariantFor] = useState<Product | null>(null);
  const [comboFor, setComboFor] = useState<Product | null>(null);
  const [keypadFor, setKeypadFor] = useState<Product | null>(null);
  const [showHalfHalf, setShowHalfHalf] = useState(false);
  const [showExtraModal, setShowExtraModal] = useState(false);
  const [extraTargetKey, setExtraTargetKey] = useState<string | null>(null);

  useEffect(() => {
    if (activeTab === '' && (categories.length > 0 || hasUncategorized)) {
      const first = categories[0];
      setActiveTab(first ? String(first.id) : 'otros');
    }
  }, [categories, hasUncategorized, activeTab]);

  const activeCategoryName =
    activeTab === 'otros'
      ? 'Sin categoría'
      : categories.find((c) => String(c.id) === activeTab)?.name;

  const visibleProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q) {
      return products.filter((p) => p.name.toLowerCase().includes(q));
    }
    if (activeTab === 'otros') return products.filter((p) => p.category_id === null);
    if (activeTab === '') return [];
    return products.filter((p) => p.category_id === Number(activeTab));
  }, [products, activeTab, search]);

  function checkExtras(p: Product): boolean {
    return canProductTakeExtras(p, allCategories, extraCatIds, extraProducts);
  }

  function handleAddProduct(product: Product, isOptionsTrigger = false) {
    if (isProductUnavailable(product)) {
      notify(`«${product.name}» está marcado como sin stock/pausado.`, 'warning');
    }

    if (product.is_combo === 1) {
      setComboFor(product);
      return;
    }

    if (isOptionsTrigger) {
      setVariantFor(product);
      return;
    }

    if (product.is_open_price === 1) {
      setKeypadFor(product);
      return;
    }

    const hasGeneralPrice = Boolean(product.price && Number(product.price) > 0);
    if (product.has_variants === 1 && !hasGeneralPrice) {
      setVariantFor(product);
      return;
    }

    if (product.has_variants === 1) {
      const defaultVariant = pickDefaultVariant(product);
      if (defaultVariant) {
        pickVariant(product, defaultVariant, []);
        return;
      }
    }

    onAddLine({
      key: `p${product.id}`,
      product,
      quantity: 1,
      unitPrice: Number(product.price) || 0,
      label: product.name,
    });
  }

  function pickVariant(
    product: Product,
    variant: ProductVariant | undefined,
    selectedExtras: Product[],
  ) {
    const extrasSum = selectedExtras.reduce((s, e) => s + (Number(e.price) || 0), 0);
    const extrasKey = selectedExtras
      .map((e) => e.id)
      .sort((a, b) => a - b)
      .join(',');
    const basePrice = Number(variant ? variant.price : product.price) || 0;
    const baseLabel = variant ? `${product.name} — ${variant.label}` : product.name;
    const label =
      selectedExtras.length > 0
        ? `${baseLabel} (+ ${selectedExtras.map((e) => e.name).join(', ')})`
        : baseLabel;

    onAddLine({
      key: `p${product.id}-v${variant?.id ?? 0}-ex${extrasKey}`,
      product,
      ...(variant ? { variant } : {}),
      quantity: 1,
      unitPrice: basePrice + extrasSum,
      label,
    });
    setVariantFor(null);
  }

  function confirmCombo(
    product: Product,
    result: { selections: ComboSelection[]; summaryLabel: string },
  ) {
    const sig = result.selections
      .map((s) => `${s.group_id}:${s.product_ids.join(',')}`)
      .join('|');
    onAddLine({
      key: `combo-${product.id}-${sig}-${uuid().slice(0, 4)}`,
      product,
      quantity: 1,
      unitPrice: Number(product.price) || 0,
      label: result.summaryLabel,
      comboSelections: result.selections,
    });
    setComboFor(null);
  }

  function confirmOpenPrice(product: Product, amount: number) {
    onAddLine({
      key: `open-${uuid()}`,
      product,
      quantity: 1,
      unitPrice: amount,
      label: product.name,
    });
    setKeypadFor(null);
  }

  return (
    <>
      {/* Buscador rápido */}
      <div
        style={{
          display: 'flex',
          gap: '8px',
          alignItems: 'center',
          marginBottom: '8px',
        }}
      >
        <div style={{ position: 'relative', flex: 1 }}>
          <input
            type="search"
            className="t-input"
            placeholder="🔍 Buscar producto…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{
              width: '100%',
              minHeight: compact ? '36px' : '40px',
              paddingRight: search ? '34px' : undefined,
              fontSize: '14px',
            }}
          />
          {search && (
            <button
              type="button"
              aria-label="Limpiar búsqueda"
              onClick={() => setSearch('')}
              style={{
                position: 'absolute',
                right: '8px',
                top: '50%',
                transform: 'translateY(-50%)',
                background: 'transparent',
                border: 'none',
                color: 'var(--muted)',
                fontSize: '16px',
                cursor: 'pointer',
              }}
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Categorías + Mitad y Mitad + Extra */}
      {!search.trim() && (
        <div className="cat-tabs">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`cat-tab${activeTab === String(c.id) ? ' cat-tab--active' : ''}`}
              onClick={() => setActiveTab(String(c.id))}
            >
              {!compact && <CategoryIcon name={c.name} size={28} className="category-icon" />}
              <span className="cat-tab__label">{c.name}</span>
            </button>
          ))}
          {hasUncategorized && (
            <button
              type="button"
              className={`cat-tab${activeTab === 'otros' ? ' cat-tab--active' : ''}`}
              onClick={() => setActiveTab('otros')}
            >
              {!compact && <CategoryIcon name="Sin categoría" size={28} className="category-icon" />}
              <span className="cat-tab__label">Otros</span>
            </button>
          )}
          <button
            type="button"
            className="cat-tab"
            style={{ background: 'var(--red, #c8463a)', color: '#fff', fontWeight: 700 }}
            onClick={() => setShowHalfHalf(true)}
          >
            <span className="cat-tab__glyph" aria-hidden="true">½</span>
            <span className="cat-tab__label">Mitad y Mitad</span>
          </button>
          {onAttachExtra && extraProducts.length > 0 && (
            <button
              type="button"
              className="cat-tab"
              disabled={lines.length === 0}
              style={{
                background: 'rgba(253, 183, 64, 0.16)',
                color: 'var(--ocre, #fdb740)',
                borderColor: 'var(--ocre, #fdb740)',
                fontWeight: 700,
                opacity: lines.length === 0 ? 0.5 : 1,
              }}
              onClick={() => {
                setExtraTargetKey(lines[lines.length - 1]?.key ?? null);
                setShowExtraModal(true);
              }}
              title="Agregar un extra a un producto del pedido"
            >
              <span className="cat-tab__glyph" aria-hidden="true">+</span>
              <span className="cat-tab__label">Extra a pizza</span>
            </button>
          )}
        </div>
      )}

      {/* Grilla de productos */}
      <div className={compact ? 'round-grid' : 'sale__products'}>
        <ProductGrid
          products={visibleProducts}
          onAdd={handleAddProduct}
          canHaveOptions={(p) => p.has_variants === 1 || checkExtras(p)}
          categoryName={search.trim() ? undefined : activeCategoryName}
        />
      </div>

      {variantFor && (
        <VariantPicker
          product={variantFor}
          extras={checkExtras(variantFor) ? extraProducts : []}
          onPick={(v, selectedExtras) => pickVariant(variantFor, v, selectedExtras)}
          onClose={() => setVariantFor(null)}
        />
      )}

      {comboFor && (
        <ComboPickerModal
          product={comboFor}
          onConfirm={(res) => confirmCombo(comboFor, res)}
          onClose={() => setComboFor(null)}
        />
      )}

      {keypadFor && (
        <PriceKeypad
          product={keypadFor}
          onConfirm={(amount) => confirmOpenPrice(keypadFor, amount)}
          onClose={() => setKeypadFor(null)}
        />
      )}

      {showHalfHalf && (
        <HalfHalfModal
          products={products}
          categories={categories}
          onAdd={({ product, secondProduct, unitPrice, label }) => {
            onAddLine({
              key: `half-${product.id}-${secondProduct.id}-${uuid()}`,
              product,
              quantity: 1,
              unitPrice,
              label,
            });
          }}
          onClose={() => setShowHalfHalf(false)}
        />
      )}

      {showExtraModal && onAttachExtra && (
        <div className="overlay" style={{ zIndex: 80 }} onClick={() => setShowExtraModal(false)}>
          <div className="sheet sheet--tall" onClick={(e) => e.stopPropagation()}>
            <h2 className="sheet__title">🧀 Agregar Extra</h2>
            {lines.length > 1 ? (
              <div style={{ marginBottom: 10 }}>
                <label className="muted-text" style={{ display: 'block', marginBottom: 4 }}>
                  Elegí a qué ítem sumarle el extra:
                </label>
                <select
                  className="t-input"
                  value={extraTargetKey ?? lines[lines.length - 1]?.key ?? ''}
                  onChange={(e) => setExtraTargetKey(e.target.value)}
                >
                  {lines.map((l) => (
                    <option key={l.key} value={l.key}>
                      {l.label} ({formatARS(l.unitPrice)})
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p className="muted-text" style={{ marginTop: 0 }}>
                Se sumará a: <strong>{lines[lines.length - 1]?.label ?? ''}</strong>
              </p>
            )}
            <div className="variant-pick-grid">
              {extraProducts.map((ex) => (
                <button
                  key={ex.id}
                  type="button"
                  className="variant-pick"
                  onClick={() => {
                    const target = extraTargetKey ?? lines[lines.length - 1]?.key;
                    if (target) onAttachExtra(target, ex);
                    setShowExtraModal(false);
                    setExtraTargetKey(null);
                  }}
                >
                  <span className="variant-pick__label">+ {ex.name}</span>
                  <span className="variant-pick__price">+{formatARS(Number(ex.price) || 0)}</span>
                </button>
              ))}
            </div>
            <button type="button" className="sheet__cancel" onClick={() => setShowExtraModal(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </>
  );
}
