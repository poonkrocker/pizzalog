/**
 * Parseo seguro de fechas MySQL ("YYYY-MM-DD HH:MM:SS") e ISO-8601.
 * Android 8.1 Oreo (Chromium 61) devuelve Invalid Date si falta la 'T'.
 */
export function parseDateSafe(raw?: string | null): Date | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const normalized = s.includes('T') ? s : s.replace(' ', 'T');
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function formatTimeAR(raw?: string | null, fallback = '--:--'): string {
  const d = parseDateSafe(raw);
  if (!d) return fallback;
  try {
    return d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
  }
}

export function formatDateTimeAR(raw?: string | null, fallback = '—'): string {
  const d = parseDateSafe(raw);
  if (!d) return fallback;
  try {
    return d.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short', hour12: false });
  } catch {
    return formatTimeAR(raw, fallback);
  }
}

export function minutesSinceSafe(raw?: string | null): number {
  const d = parseDateSafe(raw);
  if (!d) return 0;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
}
