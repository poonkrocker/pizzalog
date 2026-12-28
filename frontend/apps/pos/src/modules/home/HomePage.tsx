import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatARS } from '@pizzalog/shared';
import { useAuth } from '@/lib/auth';
import { useBusiness } from '@/lib/business';
import { useOnline } from '@/lib/network';
import { usePosConfig } from '@/lib/posConfig';
import { formatTimeAR } from '@/lib/datetime';
import { canAccessCash, canTakeOrders, isKitchenOnly } from '@/lib/permissions';
import { useCurrentCashSession } from '@/modules/cash/hooks';
import { useOrders } from '@/modules/orders/hooks';
import { getPrinterSettings } from '@/print/printer';

const INITIAL_ROUTE_KEY = 'pizzalog_pos_initial_routed';

export function HomePage() {
  const { user } = useAuth();
  const { business } = useBusiness();
  const { config: posConfig, loaded: posConfigLoaded } = usePosConfig();
  const online = useOnline();
  const navigate = useNavigate();
  const { data: cashSession, isLoading: cashLoading } = useCurrentCashSession();
  const ordersQuery = useOrders();
  const [useDigitalKds, setUseDigitalKds] = useState(true);

  const showCash = canAccessCash(user?.role);
  const showOrders = canTakeOrders(user?.role);
  const kitchenOnly = isKitchenOnly(user?.role);
  const isCashOpen = Boolean(cashSession && cashSession.status === 'open');
  const activeOrdersCount = (ordersQuery.data ?? []).filter(
    (o) => o.status !== 'delivered' && o.status !== 'cancelled',
  ).length;
  const newOrdersCount = (ordersQuery.data ?? []).filter((o) => o.status === 'received').length;

  useEffect(() => {
    void getPrinterSettings().then((s) => {
      if (business?.use_digital_kds !== undefined) {
        setUseDigitalKds(business.use_digital_kds === 1 && s.useDigitalKds !== false);
      } else {
        setUseDigitalKds(s.useDigitalKds !== false);
      }
    });
  }, [business?.use_digital_kds]);

  useEffect(() => {
    if (kitchenOnly) {
      navigate('/cocina', { replace: true });
      return;
    }
    if (!posConfigLoaded) return;
    try {
      if (sessionStorage.getItem(INITIAL_ROUTE_KEY)) return;
      sessionStorage.setItem(INITIAL_ROUTE_KEY, '1');
    } catch {
      return;
    }
    const target = posConfig.default_home_route;
    if (target && target !== '/') {
      if ((target === '/venta' || target === '/salon') && showOrders) {
        navigate(target, { replace: true });
      } else if (target === '/cocina' && useDigitalKds) {
        navigate(target, { replace: true });
      }
    }
  }, [kitchenOnly, posConfigLoaded, posConfig.default_home_route, showOrders, useDigitalKds, navigate]);

  return (
    <div className="home retro-home">
      {/* Saludo */}
      <div className="retro-home__welcome">
        <h1 className="retro-home__greeting">
          Hola{user?.name ? `, ${user.name}` : ''} 👋
        </h1>
        <p className="retro-home__connection">
          {online ? '🟢 Conectado con el servidor' : '🟠 Trabajando en modo local (sin conexión)'}
        </p>
      </div>

      {/* Widget de Estado de Turno / Caja */}
      {showCash && !cashLoading && (
        <div
          onClick={() => navigate('/caja')}
          className="retro-home__cash"
          style={{
            cursor: 'pointer',
            marginBottom: '24px',
            background: 'var(--surface)',
            border: `2px solid ${isCashOpen ? 'var(--success)' : 'var(--ocre)'}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, textTransform: 'uppercase', color: isCashOpen ? 'var(--success)' : 'var(--ocre)', marginBottom: '4px' }}>
              {isCashOpen ? `🟢 Turno Activo #${cashSession?.id}` : '🟡 Caja Cerrada'}
            </div>
            <div style={{ fontSize: '18px', fontWeight: 800, color: 'var(--text)' }}>
              {isCashOpen
                ? `Efectivo: ${formatARS(cashSession?.expected_amount ?? cashSession?.opening_amount ?? 0)}`
                : 'Abrir turno para operar'}
            </div>
            <div style={{ fontSize: '12px', color: 'var(--muted)', marginTop: '2px' }}>
              {isCashOpen
                ? `Abierto a las ${formatTimeAR(cashSession?.opened_at)}`
                : 'Tocá acá para ingresar el fondo inicial'}
            </div>
          </div>
          <button
            type="button"
            className="t-btn"
            style={{
              padding: '0 14px',
              minHeight: '38px',
              fontSize: '13px',
              background: isCashOpen ? 'var(--surface-2)' : 'var(--ocre)',
              color: isCashOpen ? 'var(--text)' : '#000',
              fontWeight: 700,
            }}
          >
            {isCashOpen ? 'Ver Caja ›' : 'Abrir ›'}
          </button>
        </div>
      )}

      {/* Menú de Módulos */}
      <h2 className="retro-home__section-title">
        Operaciones
      </h2>

      <div className="retro-home__grid">
        {/* Tomar Pedido / Venta */}
        {showOrders && (
          <div
            onClick={() => navigate('/venta')}
            className="retro-home__tile"
            style={{ cursor: 'pointer' }}
          >
            <img className="home-tile-illustration" src="/category-icons/porcion-pizza.svg" alt="" aria-hidden="true" />
            <strong className="retro-home__tile-title">Tomar Pedido</strong>
            <small className="retro-home__tile-subtitle">Salón, llevar & delivery</small>
          </div>
        )}

        {/* Pedidos Web / Delivery */}
        {showOrders && (
          <div
            onClick={() => navigate('/pedidos')}
            className="retro-home__tile"
            style={{
              cursor: 'pointer',
              position: 'relative',
              borderColor: newOrdersCount > 0 ? 'var(--ocre)' : undefined,
            }}
          >
            {activeOrdersCount > 0 && (
              <span
                style={{
                  position: 'absolute',
                  top: 10,
                  right: 10,
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 12,
                  fontWeight: 800,
                  background: newOrdersCount > 0 ? 'var(--ocre)' : 'var(--surface-2)',
                  color: newOrdersCount > 0 ? '#111' : 'var(--text)',
                }}
              >
                {newOrdersCount > 0 ? `${newOrdersCount} nuevos` : `${activeOrdersCount} activos`}
              </span>
            )}
            <img className="home-tile-illustration" src="/category-icons/channel-delivery.svg" alt="" aria-hidden="true" />
            <strong className="retro-home__tile-title">Pedidos & Delivery</strong>
            <small className="retro-home__tile-subtitle">Web, WhatsApp & cadetes</small>
          </div>
        )}

        {/* Salón */}
        {showOrders && (
          <div
            onClick={() => navigate('/salon')}
            className="retro-home__tile"
            style={{ cursor: 'pointer' }}
          >
            <img className="home-tile-illustration" src="/category-icons/libreta.svg" alt="" aria-hidden="true" />
            <strong className="retro-home__tile-title">Cuentas y Mesas</strong>
            <small className="retro-home__tile-subtitle">Croquis y salón</small>
          </div>
        )}

        {/* Turno & Caja */}
        {showCash && (
          <div
            onClick={() => navigate('/caja')}
            className="retro-home__tile"
            style={{ cursor: 'pointer' }}
          >
            <img className="home-tile-illustration" src="/category-icons/caja-registradora.svg" alt="" aria-hidden="true" />
            <strong className="retro-home__tile-title">Turno & Caja</strong>
            <small className="retro-home__tile-subtitle">Apertura, arqueo y cierre</small>
          </div>
        )}

        {/* Cocina */}
        {useDigitalKds && (
          <div
            onClick={() => navigate('/cocina')}
            className="retro-home__tile"
            style={{ cursor: 'pointer' }}
          >
            <img className="home-tile-illustration" src="/category-icons/horno.svg" alt="" aria-hidden="true" />
            <strong className="retro-home__tile-title">Cocina</strong>
            <small className="retro-home__tile-subtitle">Monitor de pedidos</small>
          </div>
        )}
      </div>
    </div>
  );
}
