import type { Role } from '@pizzalog/shared';

export function canAccessCash(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager' || role === 'cashier';
}

export function canTakeOrders(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager' || role === 'cashier' || role === 'waiter';
}

export function canCheckout(role?: Role | null, waiterCanCheckout = false): boolean {
  if (role === 'admin' || role === 'manager' || role === 'cashier') return true;
  return role === 'waiter' && waiterCanCheckout;
}

export function canCancelSession(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager';
}

export function canVoidSale(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager';
}

export function canSplitOff(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager' || role === 'cashier';
}

export function canAccessSettings(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager' || role === 'cashier';
}

export function canEditApiUrl(role?: Role | null): boolean {
  return role === 'admin' || role === 'manager';
}

export function isKitchenOnly(role?: Role | null): boolean {
  return role === 'kitchen';
}
