import { useRef } from 'react';
import { formatARS, type Product } from '@pizzalog/shared';
import { isProductUnavailable } from '@/modules/order/catalogUtils';
import { gridDisplayName, isWeeklyPizza, useSaleOrder } from './productOrder';

interface Props {
  products: Product[];
  onAdd: (product: Product, isLongPress?: boolean) => void;
  canHaveOptions?: (product: Product) => boolean;
  categoryName?: string;
}

function ProductGridItem({
  product,
  onAdd,
  hasOptionsButton,
  categoryName,
}: {
  product: Product;
  onAdd: (product: Product, isLongPress?: boolean) => void;
  hasOptionsButton: boolean;
  categoryName?: string;
}) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isLongPressRef = useRef(false);
  const isMovedRef = useRef(false);
  const startPosRef = useRef<{ x: number; y: number } | null>(null);
  const isTouchRef = useRef(false);
  const onScrollCancelRef = useRef<(() => void) | null>(null);

  function clearHold() {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (onScrollCancelRef.current) {
      window.removeEventListener('scroll', onScrollCancelRef.current, true);
      onScrollCancelRef.current = null;
    }
  }

  function startHold(clientX: number, clientY: number) {
    isLongPressRef.current = false;
    isMovedRef.current = false;
    startPosRef.current = { x: clientX, y: clientY };

    clearHold();

    const onScroll = () => {
      isMovedRef.current = true;
      clearHold();
    };
    onScrollCancelRef.current = onScroll;
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });

    timerRef.current = setTimeout(() => {
      if (!isMovedRef.current) {
        isLongPressRef.current = true;
        try {
          if ('vibrate' in navigator) navigator.vibrate(35);
        } catch {
          /* ignore */
        }
        onAdd(product, true);
      }
    }, 450);
  }

  function handleTouchStart(e: React.TouchEvent) {
    isTouchRef.current = true;
    const t = e.touches[0];
    if (t) startHold(t.clientX, t.clientY);
  }

  function handleTouchMove(e: React.TouchEvent) {
    const t = e.touches[0];
    if (t && startPosRef.current) {
      const dx = Math.abs(t.clientX - startPosRef.current.x);
      const dy = Math.abs(t.clientY - startPosRef.current.y);
      if (dx > 10 || dy > 10) {
        isMovedRef.current = true;
        clearHold();
      }
    }
  }

  function handleTouchEnd(e: React.TouchEvent) {
    clearHold();
    if (isLongPressRef.current || isMovedRef.current) {
      e.preventDefault();
    }
  }

  function handleMouseDown(e: React.MouseEvent) {
    if (isTouchRef.current) return;
    startHold(e.clientX, e.clientY);
  }

  function handleMouseUp() {
    if (isTouchRef.current) return;
    clearHold();
  }

  function handleClick(e: React.MouseEvent) {
    if (isLongPressRef.current || isMovedRef.current) {
      isLongPressRef.current = false;
      isMovedRef.current = false;
      e.preventDefault();
      return;
    }
    onAdd(product, false);
  }

  const unavailable = isProductUnavailable(product);
  const hasBasePrice = Boolean(product.price && Number(product.price) > 0);
  const activeVariants = (product.variants ?? []).filter((v) => v.is_active === 1);
  const positiveVariantPrices = activeVariants
    .map((v) => Number(v.price) || 0)
    .filter((p) => p > 0);
  const minVariantPrice = positiveVariantPrices.length > 0 ? Math.min(...positiveVariantPrices) : 0;

  const weekly = isWeeklyPizza(product);
  const shownName = weekly
    ? activeVariants.length === 1
      ? activeVariants[0]?.label ?? product.name
      : product.has_variants === 1 && activeVariants.length > 1
        ? 'Ver opciones'
        : product.name
    : gridDisplayName(product.name, categoryName);

  const showOptionsBtn = hasOptionsButton && hasBasePrice && product.is_combo !== 1;

  return (
    <div style={{ position: 'relative', display: 'flex' }}>
      <button
        type="button"
        className={weekly ? 'product-btn product-btn--featured' : 'product-btn'}
        aria-label={product.name}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={clearHold}
        onMouseDown={handleMouseDown}
        onMouseUp={handleMouseUp}
        onMouseLeave={clearHold}
        onClick={handleClick}
        style={{
          userSelect: 'none',
          WebkitUserSelect: 'none',
          width: '100%',
          opacity: unavailable ? 0.55 : 1,
        }}
      >
        <span className="product-btn__details">
          {weekly && <span className="product-btn__tag">★ Pizza de la semana</span>}
          {unavailable && (
            <span
              style={{
                fontSize: '10px',
                fontWeight: 700,
                textTransform: 'uppercase',
                color: '#f0a59b',
                background: 'rgba(215, 56, 40, 0.2)',
                padding: '1px 6px',
                borderRadius: '999px',
                alignSelf: 'flex-start',
                marginBottom: '2px',
              }}
            >
              Sin stock / Pausado
            </span>
          )}
          {product.is_combo === 1 && (
            <span
              style={{
                fontSize: '10px',
                fontWeight: 700,
                textTransform: 'uppercase',
                color: 'var(--ocre)',
                marginBottom: '1px',
              }}
            >
              🎁 Combo
            </span>
          )}
          <span className="product-btn__name">{shownName}</span>
          <span className="product-btn__price">
            {hasBasePrice
              ? formatARS(product.price)
              : minVariantPrice > 0
                ? activeVariants.length === 1
                  ? formatARS(minVariantPrice)
                  : `Desde ${formatARS(minVariantPrice)}`
                : formatARS(product.price)}
          </span>
        </span>
      </button>

      {showOptionsBtn && (
        <button
          type="button"
          aria-label={`Opciones y extras para ${product.name}`}
          title="Elegir variante o extras"
          onClick={(e) => {
            e.stopPropagation();
            onAdd(product, true);
          }}
          style={{
            position: 'absolute',
            top: '6px',
            right: '6px',
            width: '28px',
            height: '28px',
            borderRadius: '8px',
            border: '1px solid var(--line)',
            background: 'var(--surface-2)',
            color: 'var(--muted)',
            fontSize: '13px',
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            zIndex: 2,
          }}
        >
          ⚙
        </button>
      )}
    </div>
  );
}

export function ProductGrid({ products, onAdd, canHaveOptions, categoryName }: Props) {
  const ordered = useSaleOrder(products);
  if (products.length === 0) {
    return <p className="grid-empty">No hay productos en esta categoría.</p>;
  }
  return (
    <div className="product-grid">
      {ordered.map((p) => (
        <ProductGridItem
          key={p.id}
          product={p}
          onAdd={onAdd}
          hasOptionsButton={canHaveOptions ? canHaveOptions(p) : p.has_variants === 1}
          categoryName={categoryName}
        />
      ))}
    </div>
  );
}
