import type { KitchenMode } from './api';

/** The three ways a restaurant or café can send orders to its kitchen, in the order the console offers them. */
export const KITCHEN_MODES: { value: KitchenMode; label: string; text: string }[] = [
  {
    value: 'none',
    label: 'POS only, no KOT',
    text: 'Orders are saved and billed at the counter. Nothing is sent to the kitchen and no KOT is printed.',
  },
  {
    value: 'print',
    label: 'POS + KOT printed',
    text: 'Each order prints a KOT at the counter for the kitchen. Floor staff mark it served; waiters may take payment at the counter.',
  },
  {
    value: 'screen',
    label: 'POS + KOT on kitchen screen',
    text: 'Orders appear on the kitchen display, one ticket per station, and the kitchen marks them ready. Switches on the Kitchen display module and kitchen staff logins.',
  },
];

export function kitchenModeLabel(mode: KitchenMode): string {
  return KITCHEN_MODES.find((m) => m.value === mode)?.label ?? mode;
}

/** Restaurants and cafés have a kitchen: their business type offers the kitchen display module. */
export function hasKitchen(categoryModules: string[] | undefined): boolean {
  return !!categoryModules?.includes('kds');
}

/** The mode a new business gets from its plan alone: the kitchen display if the plan has it, otherwise printed KOTs. */
export function planKitchenMode(kitchenDisplayOn: boolean): KitchenMode {
  return kitchenDisplayOn ? 'screen' : 'print';
}

/**
 * What creating a business in `mode` sends with it: the KOT setting where it differs from the type's preset, and whether the
 * kitchen display is on (the module picker turns that into an override only where it differs from the plan). The same two
 * things the console's kitchen-mode endpoint sets for an existing business.
 */
export function kitchenModeChoice(mode: KitchenMode, presetKitchenTickets: boolean): { settings?: { kitchen_tickets: boolean }; kds: boolean } {
  const tickets = mode !== 'none';
  return { ...(tickets !== presetKitchenTickets ? { settings: { kitchen_tickets: tickets } } : {}), kds: mode === 'screen' };
}

/** What switching an existing business to `mode` will do, for the confirmation. */
export function kitchenSwitchNote(from: KitchenMode, to: KitchenMode): string {
  const parts: string[] = [];
  if (to === 'none') parts.push('Devices stop sending orders to the kitchen and bill them directly.');
  if (to === 'print') parts.push('New KOTs print at the counter device.');
  if (to === 'screen') parts.push('New KOTs go to the kitchen display; kitchen staff can sign in to it.');
  if (from === 'screen') parts.push('Kitchen staff lose their screen; its tickets come back if it is switched on again the same day. Floor staff mark those of open orders served (or a manager cancels them).');
  if (from === 'print') parts.push('KOTs already printed close when their bill is paid.');
  return parts.join(' ');
}
