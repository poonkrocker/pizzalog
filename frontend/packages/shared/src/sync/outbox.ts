import type { OutboxItem, OutboxStorage } from './types';

export type OutboxHandler = (item: OutboxItem) => Promise<void>;

export interface FlushResult {
  sent: number;
  failed: number;
  permanentFailed: number;
}

function extractHttpStatus(err: unknown): number | undefined {
  if (err && typeof err === 'object' && 'status' in err) {
    const s = (err as { status?: unknown }).status;
    if (typeof s === 'number') return s;
  }
  return undefined;
}

function isPermanentClientError(status: number | undefined): boolean {
  if (status === undefined) return false;
  // 401 (token vencido), 408 (timeout) y 429 (rate limit) son recuperables.
  // El resto de 4xx (ej. 400, 404, 422) son rechazos definitivos de validación.
  return status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429;
}

// Cola de operaciones que mutan, para el TPV. Hoy la usamos solo para ventas:
// si el cobro ocurre sin red, se encola y se reenvía al reconectar. El handler
// hace la llamada real (idempotente por el id/client_uuid).
export class Outbox {
  constructor(private readonly storage: OutboxStorage) {}

  async enqueue(kind: string, id: string, payload: unknown): Promise<void> {
    await this.storage.add({
      id,
      kind,
      payload,
      createdAt: Date.now(),
      attempts: 0,
      status: 'pending',
    });
  }

  all(): Promise<OutboxItem[]> {
    return this.storage.all();
  }

  async pending(): Promise<OutboxItem[]> {
    const items = await this.storage.all();
    return items.filter((i) => i.status !== 'failed');
  }

  async remove(id: string): Promise<void> {
    await this.storage.remove(id);
  }

  async retryOne(id: string, handler: OutboxHandler): Promise<{ ok: boolean; error?: string }> {
    const items = await this.storage.all();
    const item = items.find((i) => i.id === id);
    if (!item) return { ok: true };
    try {
      await handler(item);
      await this.storage.remove(item.id);
      return { ok: true };
    } catch (e) {
      const status = extractHttpStatus(e);
      const permanent = isPermanentClientError(status);
      const msg = e instanceof Error ? e.message : String(e);
      await this.storage.update({
        ...item,
        attempts: item.attempts + 1,
        status: permanent ? 'failed' : 'pending',
        lastStatus: status,
        lastError: msg,
      });
      return { ok: false, error: msg };
    }
  }

  async flush(handler: OutboxHandler, opts?: { includeFailed?: boolean }): Promise<FlushResult> {
    const items = await this.storage.all();
    const targets = opts?.includeFailed ? items : items.filter((i) => i.status !== 'failed');
    let sent = 0;
    let failed = 0;
    let permanentFailed = 0;
    for (const item of targets) {
      try {
        await handler(item);
        await this.storage.remove(item.id);
        sent++;
      } catch (e) {
        const status = extractHttpStatus(e);
        const permanent = isPermanentClientError(status);
        await this.storage.update({
          ...item,
          attempts: item.attempts + 1,
          status: permanent ? 'failed' : 'pending',
          lastStatus: status,
          lastError: e instanceof Error ? e.message : String(e),
        });
        failed++;
        if (permanent) permanentFailed++;
      }
    }
    return { sent, failed, permanentFailed };
  }
}
