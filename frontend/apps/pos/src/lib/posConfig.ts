import { useCallback, useEffect, useMemo, useState } from 'react';
import { Preferences } from '@capacitor/preferences';
import type { PosOrderChannel } from '@pizzalog/shared';
import { useBusiness } from './business';
import {
  DEFAULT_POS_CONFIG,
  fromUiChannel,
  resolveInitialChannel,
  resolvePosConfig,
  toUiChannel,
  type DevicePosConfigState,
  type UiOrderChannel,
} from './posConfigPure';

export {
  DEFAULT_POS_CONFIG,
  fromUiChannel,
  resolveInitialChannel,
  resolvePosConfig,
  toUiChannel,
  type DevicePosConfigState,
  type UiOrderChannel,
};

const DEVICE_OVERRIDE_KEY = 'pizzalog_pos_device_config';
const LAST_CHANNEL_KEY = 'pizzalog_pos_last_channel';

const DEFAULT_DEVICE_STATE: DevicePosConfigState = {
  useDeviceOverride: false,
  override: {},
};

export async function loadDevicePosConfig(): Promise<DevicePosConfigState> {
  try {
    const { value } = await Preferences.get({ key: DEVICE_OVERRIDE_KEY });
    if (!value) return { ...DEFAULT_DEVICE_STATE };
    const parsed = JSON.parse(value) as Partial<DevicePosConfigState>;
    return {
      useDeviceOverride: Boolean(parsed.useDeviceOverride),
      override: parsed.override ?? {},
    };
  } catch {
    return { ...DEFAULT_DEVICE_STATE };
  }
}

export async function saveDevicePosConfig(state: DevicePosConfigState): Promise<void> {
  await Preferences.set({ key: DEVICE_OVERRIDE_KEY, value: JSON.stringify(state) });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('pizzalog:pos-config-changed', { detail: state }));
  }
}

export async function loadLastChannel(): Promise<PosOrderChannel | null> {
  try {
    const { value } = await Preferences.get({ key: LAST_CHANNEL_KEY });
    if (value === 'salon' || value === 'takeaway' || value === 'delivery') {
      return value;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function saveLastChannel(ch: PosOrderChannel): Promise<void> {
  try {
    await Preferences.set({ key: LAST_CHANNEL_KEY, value: ch });
  } catch {
    /* ignore */
  }
}

export function usePosConfig() {
  const { business } = useBusiness();
  const [deviceState, setDeviceState] = useState<DevicePosConfigState>(DEFAULT_DEVICE_STATE);
  const [lastChannel, setLastChannel] = useState<PosOrderChannel | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([loadDevicePosConfig(), loadLastChannel()]).then(([dev, last]) => {
      if (!active) return;
      setDeviceState(dev);
      setLastChannel(last);
      setLoaded(true);
    });

    function onChange(e: Event) {
      const custom = e as CustomEvent<DevicePosConfigState>;
      if (custom.detail) setDeviceState(custom.detail);
    }
    window.addEventListener('pizzalog:pos-config-changed', onChange);
    return () => {
      active = false;
      window.removeEventListener('pizzalog:pos-config-changed', onChange);
    };
  }, []);

  const config = useMemo(
    () => resolvePosConfig(business?.pos_config, deviceState),
    [business?.pos_config, deviceState],
  );

  const updateDeviceState = useCallback(async (next: DevicePosConfigState) => {
    setDeviceState(next);
    await saveDevicePosConfig(next);
  }, []);

  const rememberChannel = useCallback(async (uiCh: UiOrderChannel) => {
    const ch = fromUiChannel(uiCh);
    setLastChannel(ch);
    await saveLastChannel(ch);
  }, []);

  return {
    config,
    businessConfig: business?.pos_config ?? null,
    deviceState,
    lastChannel,
    loaded,
    updateDeviceState,
    rememberChannel,
  };
}
