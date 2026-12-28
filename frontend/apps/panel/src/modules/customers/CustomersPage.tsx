import { useMemo, useState } from 'react';
import {
  formatARS,
  formatDateTime,
  type Customer,
  type CustomerAddress,
  type CustomerInsight,
  type CustomerInsightsSort,
  type CustomerSegment,
  type CustomerSortOption,
  type UnifiedCustomer,
} from '@pizzalog/shared';
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Loading,
  PageHeader,
  Select,
} from '@/ui';
import type { Column } from '@/ui';
import { CustomerFormModal, type CustomerFormDraft } from './CustomerFormModal';
import { CustomerReconcileModal } from './CustomerReconcileModal';
import {
  useCustomerInsights,
  useCustomers,
  useDeleteCustomer,
  useUnifiedCustomers,
} from './hooks';

type TabKey = 'originals' | 'unified' | 'insights';
type UnifiedFilter = 'all' | 'duplicates' | 'orders_only' | 'multi_address';

const CHANNEL_LABELS: Record<string, string> = {
  web: 'Carta Web',
  delivery: 'Delivery',
  takeaway: 'Take Away',
  dine_in: 'Salón',
  counter: 'Mostrador',
  whatsapp: 'WhatsApp',
};

const PAYMENT_LABELS: Record<string, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  debit: 'Débito',
  credit: 'Crédito',
  transfer: 'Transferencia',
  mercadopago: 'Mercado Pago',
  qr: 'QR',
  other: 'Otro',
};

const SEGMENT_META: Record<CustomerSegment, { label: string; tone: 'accent' | 'success' | 'warn' | 'neutral' }> = {
  vip: { label: '⭐ VIP', tone: 'accent' },
  recurrent: { label: '🔁 Recurrente', tone: 'success' },
  at_risk: { label: '⚠️ En riesgo', tone: 'warn' },
  new: { label: '🆕 Nuevo', tone: 'neutral' },
};

function whatsappHref(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let digits = phone.replace(/\D/g, '');
  if (digits.length < 8) return null;
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = `549${digits}`;
  else if (digits.startsWith('54') && !digits.startsWith('549') && digits.length === 12) {
    digits = `549${digits.slice(2)}`;
  }
  return `https://wa.me/${digits}`;
}

function formatRecency(days: number): string {
  if (days <= 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  return `Hace ${days} d`;
}

function formatAddressesPreview(addresses: CustomerAddress[] | undefined, fallback: string | null) {
  const list = addresses && addresses.length > 0
    ? addresses
    : fallback
      ? [{ label: 'Principal', address: fallback, is_primary: true }]
      : [];

  if (list.length === 0) return <span className="cust-muted">—</span>;

  const primary = list.find((a) => a.is_primary) ?? list[0];
  if (!primary) return <span className="cust-muted">—</span>;
  const extraCount = list.length - 1;

  return (
    <div className="cust-addr-cell">
      <span>{primary.address}</span>
      {extraCount > 0 && (
        <Badge tone="info">+{extraCount} {extraCount === 1 ? 'dir.' : 'dirs.'}</Badge>
      )}
    </div>
  );
}

function renderAddressPills(addresses: CustomerAddress[]) {
  if (addresses.length === 0) return <span className="cust-muted">—</span>;
  return (
    <div className="cust-addr-stack">
      {addresses.map((a, idx) => (
        <div key={`${a.id ?? idx}-${a.address}`} className="cust-addr-pill">
          <span className="cust-addr-pill__lbl">
            {a.is_primary ? '★ ' : ''}
            {a.label || (idx === 0 ? 'Principal' : `Dir. ${idx + 1}`)}
          </span>
          <span className="cust-addr-pill__val">{a.address}</span>
          {a.notes && <span className="cust-addr-pill__note">({a.notes})</span>}
        </div>
      ))}
    </div>
  );
}

function PhoneCell({ phone }: { phone: string | null }) {
  if (!phone) return <span className="cust-muted">—</span>;
  const wa = whatsappHref(phone);
  return (
    <div className="cust-phone-cell">
      <span>{phone}</span>
      {wa && (
        <a
          href={wa}
          target="_blank"
          rel="noopener noreferrer"
          className="cust-wa-link"
          title="Abrir WhatsApp"
          onClick={(e) => e.stopPropagation()}
        >
          WA ↗
        </a>
      )}
    </div>
  );
}

// ============================================================================
// TAB 1: ORIGINALES (CRUD CRM con soporte multi-dirección)
// ============================================================================

function OriginalsTab({
  onCreate,
  onEdit,
}: {
  onCreate: () => void;
  onEdit: (draft: CustomerFormDraft) => void;
}) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<CustomerSortOption>('name_asc');
  const customers = useCustomers(q, sort);
  const del = useDeleteCustomer();

  const columns: Column<Customer>[] = [
    {
      key: 'name',
      header: 'Cliente',
      render: (c) => (
        <div>
          <strong>{c.name}</strong>
          {c.email && <div className="cust-sub">{c.email}</div>}
        </div>
      ),
    },
    { key: 'phone', header: 'Teléfono', render: (c) => <PhoneCell phone={c.phone} /> },
    {
      key: 'address',
      header: 'Direcciones',
      render: (c) => formatAddressesPreview(c.addresses, c.address),
    },
    { key: 'created_at', header: 'Alta', render: (c) => formatDateTime(c.created_at) },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (c) => (
        <div className="row-actions">
          <button
            className="link"
            onClick={() =>
              onEdit({
                id: c.id,
                name: c.name,
                phone: c.phone,
                email: c.email,
                address: c.address,
                addresses: c.addresses,
                notes: c.notes,
              })
            }
          >
            Editar
          </button>
          <button
            className="link link--danger"
            onClick={() => {
              if (confirm(`¿Eliminar a "${c.name}"?`)) del.mutate(c.id);
            }}
          >
            Eliminar
          </button>
        </div>
      ),
    },
  ];

  return (
    <>
      <div className="filters">
        <Field label="Buscar">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Nombre, teléfono, dirección o email…"
          />
        </Field>
        <Field label="Ordenar por">
          <Select value={sort} onChange={(e) => setSort(e.target.value as CustomerSortOption)}>
            <option value="name_asc">Nombre (A → Z)</option>
            <option value="name_desc">Nombre (Z → A)</option>
            <option value="date_desc">Alta: más recientes</option>
            <option value="date_asc">Alta: más antiguos</option>
          </Select>
        </Field>
      </div>

      {customers.isLoading ? (
        <Loading />
      ) : customers.isError ? (
        <ErrorState message="No se pudieron cargar los clientes originales." />
      ) : (customers.data ?? []).length === 0 ? (
        <EmptyState title={q ? 'Sin resultados' : 'Todavía no hay clientes'}>
          {!q && <Button onClick={onCreate}>Crear el primero</Button>}
        </EmptyState>
      ) : (
        <DataTable
          columns={columns}
          rows={customers.data ?? []}
          renderExpand={(c) => {
            const extraAddrs = (c.addresses ?? []).length > 1;
            const hasNotes = Boolean(c.notes && c.notes.trim() !== '');
            if (!extraAddrs && !hasNotes) return null;
            return (
              <div className="cust-expand">
                {extraAddrs && (
                  <div>
                    <div className="cust-expand__title">
                      Todas las direcciones ({c.addresses!.length})
                    </div>
                    {renderAddressPills(c.addresses!)}
                  </div>
                )}
                {hasNotes && (
                  <div>
                    <div className="cust-expand__title">Notas</div>
                    <p style={{ margin: 0 }}>{c.notes}</p>
                  </div>
                )}
              </div>
            );
          }}
        />
      )}
    </>
  );
}

// ============================================================================
// TAB 2: UNIFICADOS (CRM + Pedidos, ordenable por nombre/fecha + DeepSeek)
// ============================================================================

function UnifiedTab({
  onEditDraft,
  onOpenReconcile,
}: {
  onEditDraft: (draft: CustomerFormDraft) => void;
  onOpenReconcile: () => void;
}) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<CustomerSortOption>('name_asc');
  const [filter, setFilter] = useState<UnifiedFilter>('all');
  const unified = useUnifiedCustomers(q, sort);

  const stats = unified.data?.stats;
  const rows = useMemo(() => {
    const all = unified.data?.customers ?? [];
    if (filter === 'duplicates') return all.filter((c) => c.duplicate_count > 1);
    if (filter === 'orders_only') return all.filter((c) => !c.in_crm);
    if (filter === 'multi_address') return all.filter((c) => c.addresses.length > 1);
    return all;
  }, [unified.data?.customers, filter]);

  const columns: Column<UnifiedCustomer>[] = [
    {
      key: 'name',
      header: 'Cliente',
      render: (c) => (
        <div>
          <div className="cust-name-row">
            <strong>{c.name}</strong>
            {c.duplicate_count > 1 && (
              <Badge tone="warn">×{c.duplicate_count} duplicados</Badge>
            )}
            {!c.in_crm && <Badge tone="info">Solo en pedidos</Badge>}
          </div>
          {c.email && <div className="cust-sub">{c.email}</div>}
        </div>
      ),
    },
    { key: 'phone', header: 'Teléfono', render: (c) => <PhoneCell phone={c.phone} /> },
    {
      key: 'addresses',
      header: 'Direcciones',
      render: (c) => renderAddressPills(c.addresses),
    },
    {
      key: 'orders_count',
      header: 'Pedidos',
      align: 'right',
      render: (c) =>
        c.orders_count > 0 ? (
          <div>
            <strong>{c.orders_count}</strong>
            <div className="cust-sub">{formatARS(c.total_spent)}</div>
          </div>
        ) : (
          <span className="cust-muted">0</span>
        ),
    },
    {
      key: 'last_activity_at',
      header: 'Última actividad',
      render: (c) => (
        <div>
          <div>{formatDateTime(c.last_activity_at)}</div>
          {c.last_order_at && <div className="cust-sub">Últ. pedido</div>}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      align: 'right',
      render: (c) => (
        <div className="row-actions">
          <button
            className="link"
            onClick={() =>
              onEditDraft({
                id: c.primary_customer_id ?? undefined,
                name: c.name,
                phone: c.phone,
                email: c.email,
                address: c.address,
                addresses: c.addresses,
                notes: c.notes,
              })
            }
          >
            {c.in_crm ? 'Editar' : 'Guardar en agenda'}
          </button>
        </div>
      ),
    },
  ];

  return (
    <>
      {stats && (
        <div className="cust-stats">
          <div className="cust-stat">
            <span className="cust-stat__val">{stats.total_unified}</span>
            <span className="cust-stat__lbl">Clientes unificados</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{stats.total_raw_crm}</span>
            <span className="cust-stat__lbl">Registros en Originales</span>
          </div>
          <div className={`cust-stat ${stats.duplicate_groups > 0 ? 'cust-stat--warn' : ''}`}>
            <span className="cust-stat__val">{stats.duplicate_groups}</span>
            <span className="cust-stat__lbl">Duplicados por unificar</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{stats.orders_only_count}</span>
            <span className="cust-stat__lbl">Solo en pedidos</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{stats.multi_address_count}</span>
            <span className="cust-stat__lbl">Con +1 dirección</span>
          </div>
        </div>
      )}

      <div className="cust-unified-bar">
        <div className="filters" style={{ marginBottom: 0, flex: 1 }}>
          <Field label="Buscar">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Nombre, teléfono o cualquier dirección…"
            />
          </Field>
          <Field label="Ordenar por">
            <Select value={sort} onChange={(e) => setSort(e.target.value as CustomerSortOption)}>
              <option value="name_asc">Nombre (A → Z)</option>
              <option value="name_desc">Nombre (Z → A)</option>
              <option value="date_desc">Fecha: más recientes</option>
              <option value="date_asc">Fecha: más antiguos</option>
            </Select>
          </Field>
        </div>

        <div className="cust-unified-cta">
          <Button type="button" onClick={onOpenReconcile}>
            ✨ Conciliar / Formatear con DeepSeek
          </Button>
        </div>
      </div>

      <div className="cust-pills" style={{ marginBottom: 14 }}>
        {(
          [
            ['all', 'Todos'],
            ['duplicates', `Con duplicados (${stats?.duplicate_groups ?? 0})`],
            ['orders_only', `Solo en pedidos (${stats?.orders_only_count ?? 0})`],
            ['multi_address', `Multi-dirección (${stats?.multi_address_count ?? 0})`],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            className={`cat-filter__chip ${filter === k ? 'cat-filter__chip--on' : ''}`}
            onClick={() => setFilter(k)}
          >
            {lbl}
          </button>
        ))}
      </div>

      {unified.isLoading ? (
        <Loading />
      ) : unified.isError ? (
        <ErrorState message="No se pudo cargar la vista unificada de clientes." />
      ) : rows.length === 0 ? (
        <EmptyState title="No hay clientes que coincidan con el filtro" />
      ) : (
        <DataTable columns={columns} rows={rows} keyExtractor={(r) => r.key} />
      )}
    </>
  );
}

// ============================================================================
// TAB 3: RECURRENTES & MÉTRICAS (Fidelidad, cadencia, favoritos y gasto)
// ============================================================================

function InsightsTab() {
  const [q, setQ] = useState('');
  const [segment, setSegment] = useState<string>('recurrent_all');
  const [sort, setSort] = useState<CustomerInsightsSort>('orders_desc');

  const insights = useCustomerInsights({ q, segment, sort });
  const summary = insights.data?.summary;
  const rows = insights.data?.customers ?? [];

  const columns: Column<CustomerInsight>[] = [
    {
      key: 'name',
      header: 'Cliente',
      render: (c) => {
        const seg = SEGMENT_META[c.segment];
        return (
          <div>
            <div className="cust-name-row">
              <strong>{c.name}</strong>
              <Badge tone={seg.tone}>{seg.label}</Badge>
            </div>
            <div style={{ marginTop: 3 }}>
              <PhoneCell phone={c.phone} />
            </div>
          </div>
        );
      },
    },
    {
      key: 'orders_count',
      header: 'Pedidos y frecuencia',
      align: 'right',
      render: (c) => (
        <div>
          <strong style={{ fontSize: 16 }}>{c.orders_count}</strong>
          <div className="cust-sub">
            {c.avg_days_between_orders !== null
              ? `cada ${c.avg_days_between_orders} d`
              : 'Pedido único'}
          </div>
        </div>
      ),
    },
    {
      key: 'total_spent',
      header: 'Gasto / Ticket prom.',
      align: 'right',
      render: (c) => (
        <div>
          <strong>{formatARS(c.total_spent)}</strong>
          <div className="cust-sub">Prom. {formatARS(c.avg_ticket)}</div>
        </div>
      ),
    },
    {
      key: 'favorite_products',
      header: 'Productos favoritos',
      render: (c) =>
        c.favorite_products.length > 0 ? (
          <div className="cust-fav-list">
            {c.favorite_products.map((p) => (
              <span key={p.name} className="cust-fav-chip">
                {p.name} <strong>×{p.qty}</strong>
              </span>
            ))}
          </div>
        ) : (
          <span className="cust-muted">—</span>
        ),
    },
    {
      key: 'channel',
      header: 'Canal / Pago habitual',
      render: (c) => (
        <div>
          <div>{c.favorite_channel ? (CHANNEL_LABELS[c.favorite_channel] ?? c.favorite_channel) : '—'}</div>
          {c.favorite_payment_method && (
            <div className="cust-sub">
              {PAYMENT_LABELS[c.favorite_payment_method] ?? c.favorite_payment_method}
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'addresses',
      header: 'Direcciones usadas',
      render: (c) =>
        c.addresses.length === 0 ? (
          <span className="cust-muted">Retiro / Salón</span>
        ) : (
          <div className="cust-addr-cell">
            <span>{c.addresses[0]}</span>
            {c.addresses.length > 1 && (
              <Badge tone="info">+{c.addresses.length - 1} más</Badge>
            )}
          </div>
        ),
    },
    {
      key: 'last_order_at',
      header: 'Último pedido',
      render: (c) => (
        <div>
          <strong>{formatRecency(c.days_since_last_order)}</strong>
          <div className="cust-sub">{formatDateTime(c.last_order_at)}</div>
        </div>
      ),
    },
  ];

  return (
    <>
      {summary && (
        <div className="cust-stats">
          <div className="cust-stat">
            <span className="cust-stat__val">{summary.total_ordering_customers}</span>
            <span className="cust-stat__lbl">Clientes que pidieron</span>
          </div>
          <div className="cust-stat cust-stat--accent">
            <span className="cust-stat__val">{summary.recurrent_customers}</span>
            <span className="cust-stat__lbl">Recurrentes (2+ pedidos)</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{summary.repeat_rate_pct}%</span>
            <span className="cust-stat__lbl">Tasa de recompra</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{summary.avg_orders_per_customer}</span>
            <span className="cust-stat__lbl">Pedidos prom. / cliente</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{formatARS(summary.avg_ticket)}</span>
            <span className="cust-stat__lbl">Ticket promedio</span>
          </div>
          <div className="cust-stat">
            <span className="cust-stat__val">{summary.multi_address_customers}</span>
            <span className="cust-stat__lbl">Multi-dirección</span>
          </div>
        </div>
      )}

      <div className="filters">
        <Field label="Buscar">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Nombre, teléfono o dirección…"
          />
        </Field>
        <Field label="Ordenar por">
          <Select value={sort} onChange={(e) => setSort(e.target.value as CustomerInsightsSort)}>
            <option value="orders_desc">Más pedidos</option>
            <option value="spent_desc">Mayor gasto total</option>
            <option value="recent_desc">Pedido más reciente</option>
            <option value="ticket_desc">Mayor ticket promedio</option>
          </Select>
        </Field>
      </div>

      <div className="cust-pills" style={{ marginBottom: 14 }}>
        {(
          [
            ['recurrent_all', `🔁 Recurrentes 2+ (${summary?.recurrent_customers ?? 0})`],
            ['vip', `⭐ VIP 5+ (${summary?.vip_customers ?? 0})`],
            ['at_risk', `⚠️ En riesgo +30d (${summary?.at_risk_customers ?? 0})`],
            ['new', '🆕 1 pedido'],
            ['all', `Todos (${summary?.total_ordering_customers ?? 0})`],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            className={`cat-filter__chip ${segment === k ? 'cat-filter__chip--on' : ''}`}
            onClick={() => setSegment(k)}
          >
            {lbl}
          </button>
        ))}
      </div>

      {insights.isLoading ? (
        <Loading />
      ) : insights.isError ? (
        <ErrorState message="No se pudieron calcular las métricas de clientes recurrentes." />
      ) : rows.length === 0 ? (
        <EmptyState
          title="No hay clientes en este segmento todavía"
          description="Probá cambiar el filtro a Todos para ver clientes con 1 solo pedido."
        />
      ) : (
        <DataTable
          columns={columns}
          rows={rows}
          keyExtractor={(r) => r.key}
          renderExpand={(c) => {
            if (c.addresses.length <= 1) return null;
            return (
              <div className="cust-expand">
                <div className="cust-expand__title">
                  Direcciones usadas en pedidos ({c.addresses.length})
                </div>
                <div className="cust-addr-stack">
                  {c.addresses.map((addr, i) => (
                    <div key={i} className="cust-addr-pill">
                      <span className="cust-addr-pill__lbl">Dir. {i + 1}</span>
                      <span className="cust-addr-pill__val">{addr}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          }}
        />
      )}
    </>
  );
}

// ============================================================================
// PÁGINA PRINCIPAL CON 3 PESTAÑAS
// ============================================================================

export function CustomersPage() {
  const [tab, setTab] = useState<TabKey>('originals');
  const [formOpen, setFormOpen] = useState(false);
  const [formDraft, setFormDraft] = useState<CustomerFormDraft | null>(null);
  const [reconcileOpen, setReconcileOpen] = useState(false);

  function openNew() {
    setFormDraft(null);
    setFormOpen(true);
  }

  function openEdit(draft: CustomerFormDraft) {
    setFormDraft(draft);
    setFormOpen(true);
  }

  return (
    <section>
      <PageHeader
        eyebrow="Contactos y Fidelización"
        title="Clientes"
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {tab === 'unified' && (
              <Button variant="secondary" onClick={() => setReconcileOpen(true)}>
                ✨ Conciliar con DeepSeek
              </Button>
            )}
            <Button onClick={openNew}>Nuevo cliente</Button>
          </div>
        }
      />

      <div className="area-tabs" role="tablist" aria-label="Vistas de clientes">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'originals'}
          className={`area-tab ${tab === 'originals' ? 'area-tab--active' : ''}`}
          onClick={() => setTab('originals')}
        >
          Originales
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'unified'}
          className={`area-tab ${tab === 'unified' ? 'area-tab--active' : ''}`}
          onClick={() => setTab('unified')}
        >
          Unificados
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'insights'}
          className={`area-tab ${tab === 'insights' ? 'area-tab--active' : ''}`}
          onClick={() => setTab('insights')}
        >
          Recurrentes &amp; Métricas
        </button>
      </div>

      {tab === 'originals' && <OriginalsTab onCreate={openNew} onEdit={openEdit} />}
      {tab === 'unified' && (
        <UnifiedTab
          onEditDraft={openEdit}
          onOpenReconcile={() => setReconcileOpen(true)}
        />
      )}
      {tab === 'insights' && <InsightsTab />}

      <CustomerFormModal
        open={formOpen}
        initial={formDraft}
        onClose={() => {
          setFormOpen(false);
          setFormDraft(null);
        }}
      />

      <CustomerReconcileModal
        open={reconcileOpen}
        onClose={() => setReconcileOpen(false)}
      />
    </section>
  );
}
