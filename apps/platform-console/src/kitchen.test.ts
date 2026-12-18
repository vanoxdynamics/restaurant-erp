import { describe, expect, it } from 'vitest';
import { hasKitchen, KITCHEN_MODES, kitchenModeChoice, kitchenModeLabel, kitchenSwitchNote, planKitchenMode } from './kitchen';

describe('kitchen modes', () => {
  it('offers POS only, printed KOTs and the kitchen screen', () => {
    expect(KITCHEN_MODES.map((m) => m.value)).toEqual(['none', 'print', 'screen']);
    expect(kitchenModeLabel('none')).toBe('POS only, no KOT');
    expect(kitchenModeLabel('screen')).toBe('POS + KOT on kitchen screen');
  });

  it('only restaurants and cafés have a kitchen', () => {
    expect(hasKitchen(['pos', 'kds', 'analytics'])).toBe(true);
    expect(hasKitchen(['pos', 'analytics'])).toBe(false);
    expect(hasKitchen(undefined)).toBe(false);
  });

  it('a new business follows its plan unless another mode is picked', () => {
    expect(planKitchenMode(true)).toBe('screen');
    expect(planKitchenMode(false)).toBe('print');
  });

  it('sends the KOT setting only where it differs from the preset, and the kitchen display only for the screen', () => {
    expect(kitchenModeChoice('none', true)).toEqual({ settings: { kitchen_tickets: false }, kds: false });
    expect(kitchenModeChoice('print', true)).toEqual({ kds: false });
    expect(kitchenModeChoice('screen', true)).toEqual({ kds: true });
    expect(kitchenModeChoice('print', false)).toEqual({ settings: { kitchen_tickets: true }, kds: false });
  });

  it('explains what a switch does', () => {
    expect(kitchenSwitchNote('screen', 'none')).toMatch(/bill them directly.*lose their screen.*same day.*open orders served/);
    expect(kitchenSwitchNote('print', 'none')).toMatch(/bill them directly.*printed close when their bill is paid/);
    expect(kitchenSwitchNote('none', 'print')).toBe('New KOTs print at the counter device.');
    expect(kitchenSwitchNote('print', 'screen')).toMatch(/kitchen display/);
  });
});
