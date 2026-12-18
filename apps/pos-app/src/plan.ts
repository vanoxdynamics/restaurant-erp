import { useEntitlements } from '@repo/api-client';
import { IS_COUNTER } from './device';
import { kitchenPlanOf, type KitchenPlan } from './kitchenPlan';

export type { KitchenPlan } from './kitchenPlan';

/**
 * Which kitchen workflow this restaurant or café runs: no KOTs (POS only), KOTs printed at the counter, or KOTs on the kitchen
 * display. The platform console sets it per business; see `kitchenPlanOf` for what each mode means here. Until the plan has
 * loaded the app assumes the kitchen display, the stricter workflow (the server decides either way).
 */
export function useKitchenPlan(): KitchenPlan {
  const entitlements = useEntitlements();
  return kitchenPlanOf(entitlements.data?.kitchen_mode, IS_COUNTER);
}
