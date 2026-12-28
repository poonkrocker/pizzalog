export interface CashChangeResult {
  received: number;
  change: number;
  missing: number;
  isEnough: boolean;
}

export interface CardSurchargeResult {
  surchargeAmount: number;
  finalTotal: number;
}

export interface SplitPaymentRow {
  amount: string;
  payment_method: string;
  label: string;
}

export const QUICK_ARS_BILLS = [5000, 10000, 20000, 50000] as const;

export function calculateCashChange(total: number, cashReceived: number): CashChangeResult {
  const safeTotal = Math.max(0, Math.round(total));
  const safeReceived = Math.max(0, Math.round(cashReceived));
  const diff = safeReceived - safeTotal;
  return {
    received: safeReceived,
    change: diff >= 0 ? diff : 0,
    missing: diff < 0 ? Math.abs(diff) : 0,
    isEnough: safeReceived >= safeTotal,
  };
}

export function calculateCardSurcharge(baseTotal: number, surchargePct: number): CardSurchargeResult {
  const safeBase = Math.max(0, Math.round(baseTotal));
  const safePct = Number.isFinite(surchargePct) && surchargePct > 0 ? surchargePct : 0;
  const surchargeAmount = safePct > 0 ? Math.round((safeBase * safePct) / 100) : 0;
  return {
    surchargeAmount,
    finalTotal: safeBase + surchargeAmount,
  };
}

export function buildEqualSplitRows(count: number, targetTotal: number): SplitPaymentRow[] {
  const n = Math.max(2, Math.floor(count));
  const safeTotal = Math.max(0, Math.round(targetTotal));
  const baseShare = Math.floor(safeTotal / n);
  const remainder = Math.round(safeTotal - baseShare * (n - 1));
  return Array.from({ length: n }, (_, idx) => ({
    amount: String(idx === n - 1 ? remainder : baseShare),
    payment_method: idx === 0 ? 'cash' : 'transfer',
    label: `Persona ${idx + 1}`,
  }));
}
