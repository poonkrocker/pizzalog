import { encodeRasterBitmap } from './escpos';

const rasterCache = new Map<string, string>();

/**
 * Descarga un logo (URL CORS-friendly o data URL) y lo rasteriza a bytes ESC/POS GS v 0.
 * Si falla CORS o carga, devuelve null sin romper la impresión del ticket.
 */
export async function rasterizeLogoForEscPos(
  logoUrl?: string | null,
  maxWidthPx = 224,
): Promise<string | null> {
  if (!logoUrl || typeof document === 'undefined') return null;
  const cacheKey = `${logoUrl}@${maxWidthPx}`;
  const cached = rasterCache.get(cacheKey);
  if (cached) return cached;

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.crossOrigin = 'anonymous';
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No se pudo cargar el logo'));
      el.src = logoUrl;
    });

    const scale = Math.min(1, maxWidthPx / Math.max(1, img.naturalWidth));
    const w = Math.max(8, Math.floor((img.naturalWidth * scale) / 8) * 8);
    const h = Math.max(8, Math.min(160, Math.round(img.naturalHeight * scale)));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const { data } = ctx.getImageData(0, 0, w, h);
    const mono = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const r = data[i * 4] ?? 255;
      const g = data[i * 4 + 1] ?? 255;
      const b = data[i * 4 + 2] ?? 255;
      const a = data[i * 4 + 3] ?? 255;
      const lum = a < 80 ? 255 : 0.299 * r + 0.587 * g + 0.114 * b;
      mono[i] = lum < 155 ? 1 : 0;
    }

    const bytes = encodeRasterBitmap(w, h, mono);
    rasterCache.set(cacheKey, bytes);
    return bytes;
  } catch {
    return null;
  }
}
