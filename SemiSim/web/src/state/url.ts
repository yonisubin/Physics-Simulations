// Shareable URLs (FR-26): device, parameters, models and bias in the hash.
import { useEffect } from 'react';
import { useStore } from './store';
import type { DeviceKind } from './params';

interface Shared {
  v: 1;
  device: DeviceKind;
  devices: unknown;
  models: unknown;
  temperature: number;
  bias: Record<DeviceKind, number>;
  field2d?: string;
}

function encode(s: Shared): string {
  const json = JSON.stringify(s);
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decode(h: string): Shared | null {
  try {
    const b = h.replace(/-/g, '+').replace(/_/g, '/');
    const json = decodeURIComponent(escape(atob(b)));
    const v = JSON.parse(json);
    return v && v.v === 1 ? v : null;
  } catch {
    return null;
  }
}

export function shareUrl(): string {
  const s = useStore.getState();
  const h = encode({ v: 1, device: s.device, devices: s.devices, models: s.models, temperature: s.temperature, bias: s.bias, field2d: s.field2d });
  return `${location.origin}${location.pathname}#s=${h}`;
}

export function loadFromHash(): boolean {
  const m = /[#&]s=([^&]+)/.exec(location.hash);
  if (!m) return false;
  const v = decode(m[1]);
  if (!v) return false;
  const cur = useStore.getState();
  useStore.setState({
    device: v.device,
    devices: { ...cur.devices, ...(v.devices as object) } as typeof cur.devices,
    models: { ...cur.models, ...(v.models as object) },
    temperature: v.temperature ?? 300,
    bias: { ...cur.bias, ...v.bias },
    field2d: (v.field2d as typeof cur.field2d) ?? cur.field2d,
  });
  return true;
}

/** Mirror the state into the URL (replaceState, debounced). */
export function useUrlSync() {
  const snapshot = useStore((s) => JSON.stringify([s.device, s.devices, s.models, s.temperature, s.bias, s.field2d]));
  useEffect(() => {
    const t = setTimeout(() => {
      const url = shareUrl();
      history.replaceState(null, '', url);
    }, 400);
    return () => clearTimeout(t);
  }, [snapshot]);
}
