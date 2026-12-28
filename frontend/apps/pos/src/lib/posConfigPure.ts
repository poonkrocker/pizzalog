import type {
  PosConfig,
  PosDefaultChannelMode,
  PosOrderChannel,
} from '@pizzalog/shared';

export type UiOrderChannel = 'here' | 'takeaway' | 'delivery';

export const DEFAULT_POS_CONFIG: PosConfig = {
  default_channel: 'takeaway',
  enabled_channels: ['salon', 'takeaway', 'delivery'],
  default_payment_flow: 'pay_now',
  default_home_route: '/',
  waiter_can_checkout: false,
  apply_card_surcharge: false,
  quick_notes: ['Sin cebolla', 'Sin aceitunas', 'Bien cocida', 'Cortada en 8', 'Sin sal', 'Salsa aparte'],
};

export interface DevicePosConfigState {
  useDeviceOverride: boolean;
  override: Partial<PosConfig>;
}

export function toUiChannel(ch: PosOrderChannel): UiOrderChannel {
  return ch === 'salon' ? 'here' : ch;
}

export function fromUiChannel(ch: UiOrderChannel): PosOrderChannel {
  return ch === 'here' ? 'salon' : ch;
}

export function resolvePosConfig(
  businessConfig?: Partial<PosConfig> | null,
  deviceState?: DevicePosConfigState | null,
): PosConfig {
  const base: PosConfig = {
    ...DEFAULT_POS_CONFIG,
    ...(businessConfig ?? {}),
    enabled_channels:
      businessConfig?.enabled_channels && businessConfig.enabled_channels.length > 0
        ? businessConfig.enabled_channels
        : DEFAULT_POS_CONFIG.enabled_channels,
    quick_notes:
      businessConfig?.quick_notes && businessConfig.quick_notes.length > 0
        ? businessConfig.quick_notes
        : DEFAULT_POS_CONFIG.quick_notes,
  };

  if (!deviceState?.useDeviceOverride) {
    return base;
  }

  const ov = deviceState.override ?? {};
  return {
    ...base,
    ...ov,
    enabled_channels:
      ov.enabled_channels && ov.enabled_channels.length > 0
        ? ov.enabled_channels
        : base.enabled_channels,
    quick_notes:
      ov.quick_notes && ov.quick_notes.length > 0
        ? ov.quick_notes
        : base.quick_notes,
  };
}

/**
 * Determina en qué canal arranca la pantalla de Pedido.
 * Devuelve `null` cuando `default_channel === 'ask_first'` y hay más de 1 canal habilitado.
 */
export function resolveInitialChannel(
  cfg: PosConfig,
  lastChannel: PosOrderChannel | null,
  online: boolean,
): UiOrderChannel | null {
  const available = online
    ? cfg.enabled_channels
    : cfg.enabled_channels.filter((c) => c !== 'salon');

  const safeList: PosOrderChannel[] = available.length > 0 ? available : ['takeaway'];

  if (safeList.length === 1) {
    return toUiChannel(safeList[0]!);
  }

  const mode: PosDefaultChannelMode = cfg.default_channel;
  if (mode === 'ask_first') {
    return null;
  }
  if (mode === 'remember_last') {
    const picked = lastChannel && safeList.includes(lastChannel) ? lastChannel : safeList[0]!;
    return toUiChannel(picked);
  }
  if (safeList.includes(mode)) {
    return toUiChannel(mode);
  }
  return toUiChannel(safeList[0]!);
}
