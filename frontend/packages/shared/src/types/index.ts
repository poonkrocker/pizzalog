// Entidades del dominio, espejando los contratos del backend Pizzalog.

export type Role = 'admin' | 'manager' | 'cashier' | 'kitchen' | 'waiter';

export interface User {
  id: number;
  business_id: number;
  name: string;
  email: string;
  role: Role;
  username?: string | null;
  allowed_modules?: string[] | null;
  can_use_pos?: boolean;
  staff_person_id?: number | null;
  staff_person_code?: string | null;
  staff_code?: string | null;
  hourly_rate?: number | null;
  is_active: number;
}

export interface Category {
  id: number;
  name: string;
  sort_order: number;
  product_count?: number;
  products_count?: number;
  allows_extras?: number | boolean;
  target_category_ids?: number[] | null;
}

/** Claves de visible_days (lunes a domingo, en inglés como las guarda el back). */
export type WeekDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

export interface Product {
  id: number;
  category_id: number | null;
  sort_order: number;
  name: string;
  description: string | null;
  price: number;
  cost: number | null;
  cost_is_current?: number;
  cost_engine_version?: string | null;
  cost_input_hash?: string | null;
  cost_calculated_at?: string | null;
  image_url: string | null;
  track_stock: number;
  stock?: number;
  stock_quantity?: number;
  stock_min?: number;
  is_active: number;
  has_variants: number;
  is_combo: number;
  is_open_price: number;
  is_combinable?: number;
  // Visibilidad (migración 011 y 024)
  show_online: number;
  show_in_salon?: number;
  is_available: number;
  is_secret: number;
  is_vegan_opt: number;
  badge_text: string | null;
  /** Unidades vendidas en los últimos 30 días (solo en el listado /products). */
  sold_30d?: number;
  visible_days: WeekDay[] | null;   // null = todos los días
  visible_from: string | null;      // 'HH:MM' — null = sin restricción
  visible_until: string | null;     // 'HH:MM' — si es < visible_from, cruza medianoche
  options?: ProductOption[];
  variants?: ProductVariant[];
  combo?: Combo;
}

// --- Combos ---------------------------------------------------------------

export interface ComboItem {
  product_id: number;
  name: string;
  price: number;
  image_url: string | null;
}

export interface ComboGroup {
  id: number;
  name: string;
  select_count: number;
  sort_order: number;
  items: ComboItem[];
}

export interface Combo {
  groups: ComboGroup[];
}

/** Lo que el cliente eligió en cada grupo, al agregar el combo al carrito. */
export interface ComboSelection {
  group_id: number;
  product_ids: number[];
}

export interface ProductOptionValue {
  id: number;
  value: string;
  sort_order: number;
}

export interface ProductOption {
  id: number;
  name: string;
  sort_order: number;
  values: ProductOptionValue[];
}

export interface ProductVariant {
  id: number;
  label: string;
  price: number;
  sku: string | null;
  sort_order: number;
  is_active: number;
  option_value_ids: number[];
}

// --- Ventas ---------------------------------------------------------------

export type SaleChannel =
  | 'counter'
  | 'takeaway'
  | 'delivery'
  | 'web'
  | 'whatsapp'
  | 'pedidosya'
  | 'rappi'
  | 'phone'
  | 'dine_in' | 'salon';

export interface SaleItemInput {
  product_id: number | null;
  variant_id?: number;
  product_name: string;
  unit_price: number;
  quantity: number;
  note?: string;
  combo_selections?: ComboSelection[];
}

export interface PaymentSlice {
  amount: number;
  payment_method: string;
  label?: string;
}

export interface SaleInput {
  client_uuid: string; // idempotencia: clave para el reenvío offline
  items: SaleItemInput[];
  payment_method: string;
  payments?: PaymentSlice[];
  discount?: number;
  surcharge?: number;
  channel?: SaleChannel;
  cash_session_id?: number | null;
  client_created_at?: string;
  note?: string;
}

export interface Sale {
  id: number;
  sale_number: number;
  user_id?: number | null;
  user_name?: string | null;
  cash_session_id?: number | null;
  note?: string | null;
  subtotal: number;
  discount: number;
  total: number;
  payment_method: string;
  channel: SaleChannel;
  status: string;
  created_at: string;
}

export interface SaleItem {
  id: number;
  product_id: number | null;
  product_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
}

export interface SaleDetail extends Sale {
  note: string | null;
  items: SaleItem[];
}

// --- Salón ----------------------------------------------------------------

export interface TableArea {
  id: number;
  name: string;
  sort_order: number;
}

export interface BusinessTheme {
  bg?: string;
  accent?: string;
  link?: string;
  text?: string;
  pattern?: 'mosaico' | 'liso' | 'rayas' | 'lunares';
}

export interface ReceiptConfig {
  show_logo?: boolean;
  header_text?: string | null;
  footer_text?: string | null;
  show_customer_info?: boolean;
  show_comments?: boolean;
  language?: string;
}

export type PosOrderChannel = 'salon' | 'takeaway' | 'delivery';
export type PosDefaultChannelMode = PosOrderChannel | 'remember_last' | 'ask_first';
export type PosPaymentFlow = 'pay_now' | 'defer_to_account';
export type PosHomeRoute = '/' | '/venta' | '/salon' | '/cocina';

export interface PosConfig {
  default_channel: PosDefaultChannelMode;
  enabled_channels: PosOrderChannel[];
  default_payment_flow: PosPaymentFlow;
  default_home_route: PosHomeRoute;
  waiter_can_checkout: boolean;
  apply_card_surcharge: boolean;
  quick_notes: string[];
}

export interface Business {
  id: number;
  name: string;
  slug: string;
  phone: string | null;
  address: string | null;
  /** Link "Compartir" del perfil de Google Maps. Reemplaza a latitude/longitude. */
  google_maps_url: string | null;
  description: string | null;
  logo_url: string | null;
  accepts_online_orders: number;
  use_digital_kds?: number;
  transfer_alias: string | null;
  card_surcharge_pct: number;
  pay_methods_pickup: string[];
  pay_methods_delivery: string[];
  theme: BusinessTheme | null;
  receipt_config?: ReceiptConfig | null;
  pos_config?: Partial<PosConfig> | null;
}

// --- Horarios de atención (gatean el pedido online, no la carta) -----------

/** day_of_week: 0 = domingo … 6 = sábado. */
export interface BusinessHour {
  id?: number;
  day_of_week: number;
  opens_at: string;   // 'HH:MM'
  closes_at: string;  // 'HH:MM' — si es <= opens_at, cruza medianoche
}

// --- Redes sociales --------------------------------------------------------

/** platform es texto libre: el ícono se resuelve en el front, con fallback. */
export interface SocialLink {
  id?: number;
  platform: string;
  url: string;
  sort_order?: number;
}

export type TableShape = 'round' | 'square' | 'rect';
export type TableKind = 'table' | 'bar';

export interface Table {
  id: number;
  area_id: number;
  label: string;
  kind: TableKind;
  capacity: number;
  shape: TableShape;
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
  rotation: number;
  is_active: number;
}

export interface FloorTable {
  id: number;
  label: string;
  kind: TableKind;
  capacity: number;
  shape: TableShape;
  pos_x: number;
  pos_y: number;
  width: number;
  height: number;
  rotation: number;
  status: 'free' | 'occupied' | 'bar';
  open_count: number;
  session_id: number | null;
  session_subtotal?: number;
  session_status?: SessionStatus | null;
}

export interface FloorArea {
  id: number;
  name: string;
  tables: FloorTable[];
}

export type RoundStatus = 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';

export interface RoundItem {
  id: number;
  product_id: number | null;
  name: string;
  qty: number;
  unit_price: number;
  original_unit_price?: number | null;
  discount_pct?: number;
  note: string | null;
  status: 'ordered' | 'cancelled';
  line_total?: number;
}

export interface Round {
  id: number;
  session_id?: number;
  number: number;
  status: RoundStatus;
  note: string | null;
  printed_at: string | null;
  items: RoundItem[];
}

export interface SessionTable {
  id: number;
  label: string;
  area_name?: string;
}

export type SessionStatus = 'open' | 'bill_requested' | 'closed' | 'cancelled';

export interface TableSession {
  id: number;
  status: SessionStatus;
  party_size: number | null;
  label?: string | null;
  opened_at?: string;
  note: string | null;
  // Detalle (cuenta en vivo)
  tables?: SessionTable[];
  rounds?: Round[];
  totals?: { items_count: number; subtotal: number };
  // Resumen (listado de cuentas abiertas)
  subtotal?: number;
  tables_label?: string;
  table_ids?: number[];
}

// --- Cocina ---------------------------------------------------------------

export interface KitchenRoundItem {
  id: number;
  product_id: number | null;
  name: string;
  qty: number;
  note: string | null;
}

export interface KitchenRound {
  id: number;
  session_id: number;
  number: number;
  status: RoundStatus;
  tables_label: string | null;
  note: string | null;
  printed: boolean;
  is_paid?: boolean;
  printed_at: string | null;
  created_at: string;
  items: KitchenRoundItem[];
}

// --- Abastecimiento y contactos -------------------------------------------

export interface Supplier {
  id: number;
  name: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  cuit: string | null;
  notes: string | null;
  is_active: number;
}

export interface Supply {
  id: number;
  name: string;
  category: string | null;
  unit: string;
  stock: number;
  min_stock: number | null;
  cost: number | null;
  supplier_id: number | null;
  supplier_name: string | null;
  is_active: number;
}

export type SupplyMovementType = 'restock' | 'consumption' | 'adjustment' | 'count';

export interface SupplyMovement {
  id: number;
  type: SupplyMovementType;
  quantity: number;
  reason: string | null;
  user_id: number | null;
  user_name: string | null;
  created_at: string;
}

export interface CustomerAddress {
  id?: number | null;
  label?: string | null;
  address: string;
  notes?: string | null;
  is_primary?: boolean;
}

export interface Customer {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  addresses?: CustomerAddress[];
  notes: string | null;
  created_at: string;
}

export type CustomerSortOption = 'name_asc' | 'name_desc' | 'date_desc' | 'date_asc';

export interface UnifiedCustomer {
  key: string;
  primary_customer_id: number | null;
  source_customer_ids: number[];
  duplicate_count: number;
  in_crm: boolean;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  address: string | null;
  addresses: CustomerAddress[];
  orders_count: number;
  total_spent: number;
  avg_ticket: number;
  created_at: string;
  last_order_at: string | null;
  last_activity_at: string;
}

export interface UnifiedCustomersStats {
  total_unified: number;
  total_raw_crm: number;
  duplicate_groups: number;
  orders_only_count: number;
  multi_address_count: number;
}

export interface UnifiedCustomersResponse {
  customers: UnifiedCustomer[];
  stats: UnifiedCustomersStats;
}

export type CustomerSegment = 'vip' | 'recurrent' | 'at_risk' | 'new';
export type CustomerInsightsSort = 'orders_desc' | 'spent_desc' | 'recent_desc' | 'ticket_desc';

export interface CustomerFavoriteProduct {
  name: string;
  qty: number;
}

export interface CustomerInsight {
  key: string;
  customer_id: number | null;
  name: string;
  phone: string | null;
  addresses: string[];
  orders_count: number;
  total_spent: number;
  avg_ticket: number;
  first_order_at: string;
  last_order_at: string;
  days_since_last_order: number;
  avg_days_between_orders: number | null;
  favorite_products: CustomerFavoriteProduct[];
  favorite_channel: string | null;
  favorite_payment_method: string | null;
  segment: CustomerSegment;
}

export interface CustomerInsightsSummary {
  total_ordering_customers: number;
  recurrent_customers: number;
  vip_customers: number;
  at_risk_customers: number;
  repeat_rate_pct: number;
  avg_orders_per_customer: number;
  total_orders: number;
  total_revenue: number;
  avg_ticket: number;
  multi_address_customers: number;
}

export interface CustomerInsightsResponse {
  summary: CustomerInsightsSummary;
  customers: CustomerInsight[];
}

export type CustomerReconcileActionType = 'merge' | 'format' | 'import_from_orders';

export interface CustomerReconcileAction {
  action_id: string;
  type: CustomerReconcileActionType;
  primary_customer_id: number | null;
  merge_customer_ids: number[];
  reason: string;
  before: {
    name: string;
    phone: string | null;
    email: string | null;
    addresses: string[];
  };
  after: {
    name: string;
    phone: string | null;
    email: string | null;
    notes: string | null;
    addresses: CustomerAddress[];
  };
  source: 'deepseek' | 'local' | 'orders';
}

export interface CustomerReconcilePreviewResponse {
  ai_used: boolean;
  ai_model: string | null;
  ai_note: string | null;
  has_server_key: boolean;
  total_actions: number;
  actions: CustomerReconcileAction[];
}

export interface CustomerReconcileApplyResponse {
  applied_formats: number;
  merged_records: number;
  imported_from_orders: number;
  addresses_saved: number;
}

// --- Pedidos (Delivery / Takeaway) ----------------------------------------

export type OrderStatus =
  | 'received'
  | 'confirmed'
  | 'preparing'
  | 'on_the_way'
  | 'delivered'
  | 'cancelled';

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number | null;
  product_name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  notes: string | null;
}

export interface Order {
  id: number;
  order_number: number;
  channel: SaleChannel;
  status: OrderStatus;
  customer_name: string | null;
  customer_phone: string | null;
  address: string | null;
  delivery_fee: number;
  items_total: number;
  total: number;
  payment_method: string | null;
  notes: string | null;
  sale_id: number | null;
  delivery_driver_id?: number | null;
  delivery_driver_name?: string | null;
  delivery_driver_phone?: string | null;
  created_at: string;
  items?: OrderItem[];
}

// --- Cadetes / Repartidores & Liquidación ----------------------------------

export type VehicleType = 'moto' | 'bici' | 'auto' | 'otro';

export interface DeliveryDriver {
  id: number;
  name: string;
  phone: string | null;
  vehicle_type: VehicleType;
  vehicle_plate: string | null;
  fee_per_trip: number;
  is_active: number;
  created_at?: string;
}

export interface DriverSettlementOrder {
  id: number;
  order_number: number;
  customer_name: string | null;
  customer_phone: string | null;
  address: string | null;
  total: number;
  delivery_fee: number;
  payment_method: string | null;
  status: OrderStatus;
  created_at: string;
}

export interface DriverSettlement {
  driver_id: number;
  driver_name: string;
  driver_phone: string | null;
  fee_per_trip: number;
  total_orders: number;
  cash_orders_count: number;
  cash_collected: number;
  other_payments_count: number;
  other_payments_total: number;
  total_earned_fees: number;
  net_cash_balance: number;
  orders: DriverSettlementOrder[];
}

// --- Caja y Arqueo --------------------------------------------------------

export type CashSessionStatus = 'open' | 'closed';
export type CashMovementType = 'in' | 'out';

export interface CashMovement {
  id: number;
  cash_session_id: number;
  type: CashMovementType;
  amount: number;
  reason: string | null;
  created_by?: number;
  created_at: string;
}

export interface CashSession {
  id: number;
  opened_by: number;
  opened_by_name?: string | null;
  opened_at: string;
  closed_at: string | null;
  opening_amount: number;
  closing_amount: number | null;
  expected_amount: number | null;
  difference: number | null;
  status: CashSessionStatus;
  note: string | null;
  cash_sales?: number;
  movements_in?: number;
  movements_out?: number;
  sales_by_method?: Array<{ payment_method: string; total: number; count: number }> | Record<string, number>;
  movements?: CashMovement[];
}

// --- Analytics ------------------------------------------------------------

export interface AnalyticsSummary {
  from: string;
  to: string;
  sales_count: number;
  revenue: number;
  discounts: number;
  avg_ticket: number;
  units_sold: number;
  by_channel: Array<{ channel: string; sales_count: number; revenue: number }>;
  delivery: { sales_count: number; revenue: number };
  local: { sales_count: number; revenue: number };
}

export interface AnalyticsTopProduct {
  product_id: number | null;
  name: string;
  category_name?: string | null;
  units: number;
  revenue: number;
}

export interface AnalyticsSalesPoint {
  day: string;
  sales_count: number;
  revenue: number;
}

export interface AnalyticsIngredient {
  id: number;
  name: string;
  category: string;
  units: number;
  sales_count: number;
}

export interface ProductCombination {
  p1_id: number;
  p2_id: number;
  p1_name: string;
  p2_name: string;
  p1_category_name?: string | null;
  p2_category_name?: string | null;
  pair_orders: number;
  total_revenue: number;
}

export interface IngredientCombination {
  i1_id: number;
  i2_id: number;
  i1_name: string;
  i2_name: string;
  i1_category: string;
  i2_category: string;
  orders_count: number;
  occurrences: number;
}

export interface ProductTriple {
  p1_id: number;
  p2_id: number;
  p3_id: number;
  p1_name: string;
  p2_name: string;
  p3_name: string;
  triple_orders: number;
  total_revenue: number;
}

export interface AnalyticsTimeHeatmapCell {
  weekday: number; // 0 = lunes ... 6 = domingo
  hour: number;
  sales_count: number;
  revenue: number;
}

export interface AnalyticsWinningCombinations {
  product_combinations: ProductCombination[];
  product_triples?: ProductTriple[];
  ingredient_combinations: IngredientCombination[];
}

// --- Producción / Calculadora de Masas & Costos ---------------------------

export interface DoughIngredientMap {
  flour_white_id?: number | null;
  flour_integral_id?: number | null;
  flour_semola_id?: number | null;
  biga_yeast_id?: number | null;
  poolish_yeast_id?: number | null;
  direct_yeast_id?: number | null;
  salt_id?: number | null;
  sugar_id?: number | null;
  oil_id?: number | null;
  chickpea_flour_id?: number | null;
  water_id?: number | null;
}

export interface DoughProfile {
  id: number;
  business_id: number;
  name: string;
  unit_weight_grams: number;
  hydration_pct: number;
  biga_pct: number;
  biga_water_pct: number;
  biga_yeast_pct: number;
  poolish_pct: number;
  poolish_water_pct: number;
  poolish_yeast_pct: number;
  direct_yeast_pct: number;
  salt_pct: number;
  sugar_pct: number;
  oil_pct: number;
  flour_white_pct: number;
  flour_integral_pct: number;
  flour_semola_pct: number;
  cost_per_kg: number;
  ingredient_map?: DoughIngredientMap | null;
  notes: string | null;
}

export interface DoughCalculation {
  type: 'pizza' | 'faina';
  total_weight_kg: number;
  total_flour_kg?: number;
  total_water_kg?: number;
  weight_per_unit_g: number;
  units: number;
  batches: number;
  flour_blend?: {
    white_kg: number;
    semola_kg: number;
    integral_kg: number;
  };
  biga?: {
    active: boolean;
    pct: number;
    flour_kg: number;
    water_kg: number;
    yeast_g: number;
    total_kg: number;
  };
  poolish?: {
    active: boolean;
    pct: number;
    flour_kg: number;
    water_kg: number;
    yeast_g: number;
    total_kg: number;
  };
  empaste?: {
    flour_kg: number;
    water_kg: number;
    salt_g: number;
    direct_yeast_g: number;
    sugar_g: number;
    oil_g: number;
  };
  total?: {
    chickpea_flour_kg: number;
    water_liters: number;
    salt_grams: number;
    oil_liters: number;
  };
  per_batch: {
    batches?: number;
    flour_kg?: number;
    water_kg?: number;
    biga_kg?: number;
    salt_g?: number;
    chickpea_flour_kg?: number;
    water_liters?: number;
    salt_grams?: number;
    oil_liters?: number;
  };
  cost: {
    total: number | null;
    per_kg: number | null;
    per_unit: number | null;
    status: 'complete' | 'incomplete';
  };
  whatsapp_text: string;
}

export interface RecipeIngredient {
  name: string;
  category: string;
  quantity: number;
  unit: string;
  unit_cost: number | null;
  cost_unit?: string;
  unit_mismatch?: boolean;
  total_cost: number | null;
}

export interface CostMarginProduct {
  id: number;
  name: string;
  category: string;
  price: number;
  cost: number;
  margin: number;
  margin_pct: number;
  food_cost_pct: number;
  markup_pct: number;
  suggested_price: number;
  status: 'ok' | 'review' | 'no_price';
  ingredients: RecipeIngredient[];
}

export interface CostMarginsSummary {
  total_products: number;
  avg_food_cost_pct: number;
  avg_margin_pct: number;
  review_count: number;
  no_price_count: number;
}

export interface SupplyItem {
  id: number;
  name: string;
  category: string;
  unit: string;
  cost: number | null;
}

export interface DoughProfileInput {
  ingredient_map?: DoughIngredientMap | null;
  name: string;
  unit_weight_grams: number;
  hydration_pct: number;
  biga_pct: number;
  biga_water_pct: number;
  biga_yeast_pct: number;
  poolish_pct: number;
  poolish_water_pct: number;
  poolish_yeast_pct: number;
  direct_yeast_pct: number;
  salt_pct: number;
  sugar_pct: number;
  oil_pct: number;
  flour_white_pct: number;
  flour_integral_pct: number;
  flour_semola_pct: number;
  cost_per_kg?: number;
  notes?: string | null;
}

export interface RecipeIngredientInput {
  ingredient_id?: number;
  name: string;
  category?: string;
  quantity: number;
  unit: string;
  unit_cost?: number;
}

export interface SaveRecipeInput {
  product_id?: number;
  name: string;
  category_name?: string;
  price: number;
  ingredients: RecipeIngredientInput[];
}

export interface CostMarginsResponse {
  summary: CostMarginsSummary;
  products: CostMarginProduct[];
  supplies?: SupplyItem[];
}

export interface SimulationProduct {
  id: number;
  name: string;
  category: string;
  current_price: number;
  current_cost: number;
  simulated_price: number;
  simulated_cost: number;
  simulated_margin: number;
  simulated_food_cost: number;
}

export type StudioRecipeType = 'product' | 'subrecipe';
export type StudioComponentType = 'supply' | 'recipe';
export interface StudioRecipeComponentInput {
  component_type: StudioComponentType;
  component_id: number;
  quantity: number;
  unit: string;
}
export interface SaveStudioRecipeInput {
  id?: number;
  linked_product_id?: number | null;
  name: string;
  recipe_type: StudioRecipeType;
  yield_quantity: number;
  yield_unit: string;
  price: number;
  target_food_cost_pct: number;
  components: StudioRecipeComponentInput[];
  /** Cost Engine result; backend only persists this projection and never recalculates it. */
  cost_snapshots?: Array<{ linked_product_id: number; unit_cost: number; engine_version: string; input_snapshot_hash: string }>;
}
export interface StudioRecipeComponent {
  component_type: StudioComponentType;
  component_id: number;
  name: string;
  quantity: number;
  unit: string;
  unit_cost: number | null;
  cost_unit?: string;
  unit_mismatch?: boolean;
  total_cost: number | null;
}
export interface StudioRecipe {
  id: number;
  linked_product_id: number | null;
  name: string;
  recipe_type: StudioRecipeType;
  yield_quantity: number;
  yield_unit: string;
  price: number;
  target_food_cost_pct: number;
  batch_cost: number | null;
  unit_cost: number | null;
  cost_unit?: string;
  unit_mismatch?: boolean;
  suggested_price: number | null;
  food_cost_pct: number | null;
  warnings?: string[];
  is_incomplete?: boolean;
  components: StudioRecipeComponent[];
}
export interface StudioProduct { id: number; name: string; price: number; }
export interface RecipeStudioResponse {
  recipes: StudioRecipe[];
  supplies: SupplyItem[];
  products: StudioProduct[];
  legacy_unimported_count?: number;
}
export type BusinessCostCategory = 'employees' | 'rent' | 'utilities' | 'services' | 'taxes' | 'maintenance' | 'software' | 'other';
export type CostPeriod = 'monthly' | 'weekly' | 'daily' | 'yearly';
export interface BusinessCostInput {
  name: string;
  category: BusinessCostCategory;
  quantity: number;
  amount: number;
  period: CostPeriod;
  notes?: string;
}
export interface BusinessCostItem extends BusinessCostInput {
  id: number;
  monthly_total: number;
}
export interface BusinessCostsResponse {
  items: BusinessCostItem[];
  monthly_total: number;
}

export interface SimulationResponse {
  simulation: {
    cost_delta_pct: number;
    price_delta_pct: number;
    orig_avg_food_cost: number;
    sim_avg_food_cost: number;
    delta_food_cost: number;
  };
  products: SimulationProduct[];
}

