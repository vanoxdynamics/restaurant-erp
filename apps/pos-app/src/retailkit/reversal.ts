/**
 * How an approved card/UPI terminal payment can be reversed on this device.
 *
 * - `terminal`: the app voids it on the terminal it runs on, then records it.
 * - `record`: it was charged through Pine Labs' cloud (or on another device), so the cashier voids it on the card machine
 *   first and then records it here.
 * - null: nothing to reverse.
 */
export type ReversalWay = 'terminal' | 'record' | null;

export interface ReversiblePayment {
  status: string;
  provider: string;
  terminal?: Record<string, unknown>;
}

export function reversalWay(payment: ReversiblePayment, nativeTerminal: boolean, saleOpen: boolean): ReversalWay {
  if (!saleOpen || payment.status !== 'success' || payment.provider === 'manual') return null;
  return nativeTerminal && payment.terminal?.InvoiceNumber ? 'terminal' : 'record';
}
