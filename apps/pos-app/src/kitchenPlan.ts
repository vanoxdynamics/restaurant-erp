import type { KitchenMode } from '@repo/api-client';

/**
 * What the business's kitchen mode means for this app. The platform console picks the mode per restaurant or café:
 *
 * - `none`: POS only. Nothing goes to the kitchen; orders are saved and billed as they are.
 * - `print`: KOTs print at the counter and are carried to the kitchen; floor staff mark them served.
 * - `screen`: KOTs go to the kitchen display, which starts and finishes them; floor staff serve what is ready.
 *
 * Kept free of React Native (roles are plain strings) so it can be tested with node on its own. The server enforces every rule;
 * this only picks the screens and buttons.
 */
export interface KitchenPlan {
  mode: KitchenMode;
  /** The mode came from the server. Until then the app assumes the kitchen display, the strictest of the three. */
  loaded: boolean;
  /** Orders go to the kitchen as KOTs at all (print or screen). */
  kots: boolean;
  /** KOTs are printed: the counter is the print station, a ticket has no kitchen stages. */
  slip: boolean;
  /** The kitchen works from the kitchen display: it has kitchen staff, and stages (preparing, ready). */
  screen: boolean;
  /** Whether someone with this role may bill and take payment on this device (the server's rule, plus: never from a phone). */
  canBill: (role?: string) => boolean;
}

const BILLING_ROLES = ['OWNER', 'MANAGER', 'CASHIER'];

export function kitchenPlanOf(mode: KitchenMode | undefined, isCounter: boolean): KitchenPlan {
  const effective: KitchenMode = mode ?? 'screen';
  const screen = effective === 'screen';
  return {
    mode: effective,
    loaded: mode !== undefined,
    kots: effective !== 'none',
    slip: effective === 'print',
    screen,
    // Payment happens at the counter. Without the kitchen display (KOTs on paper, or none) a waiter may bill there, as in a
    // small place with no cashier; never from a phone, which has no card machine and no printer.
    canBill: (role) => !!role && (BILLING_ROLES.includes(role) || (isCounter && !screen && role === 'WAITER')),
  };
}

/** The send button's words in each mode: on paper a waiter's phone prints the KOT itself, the counter queues it. */
export function sendLabel(plan: KitchenPlan, atCounter: boolean): string {
  if (!plan.kots) return 'Save order';
  if (plan.slip) return atCounter ? 'Send KOT' : 'Print KOT';
  return 'Send to kitchen';
}

/** What the kitchen staff's device says when the kitchen does not work from the kitchen display. */
export function kitchenOffMessage(mode: KitchenMode): string {
  return mode === 'none'
    ? 'This business does not send orders to the kitchen: the counter bills them directly. There is nothing to show here.'
    : 'Kitchen tickets are printed at the counter and carried to the kitchen, so there is no kitchen screen to use.';
}
