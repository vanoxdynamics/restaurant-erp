/**
 * Initial owner passwords: four common words and two digits, such as Maple-Tiger-Orbit-Lemon-47.
 * Easy to read out over the phone and type, about 38 bits of randomness from the browser's secure random source.
 * The owner normally replaces it at first sign-in ("Owner must choose a new password"), and sign-in is rate limited.
 */
export const WORDS = [
  'acorn', 'actor', 'adobe', 'agent', 'album', 'alpha', 'amber', 'angle', 'apple', 'apron', 'arena', 'arrow', 'aspen', 'atlas', 'attic', 'award',
  'bacon', 'badge', 'bagel', 'baker', 'bamboo', 'banjo', 'barn', 'basil', 'beach', 'bean', 'bear', 'bell', 'berry', 'bison', 'blade', 'blaze',
  'bloom', 'board', 'boat', 'bolt', 'bonus', 'brave', 'bread', 'brick', 'bride', 'brook', 'brush', 'buddy', 'cabin', 'cable', 'cacao', 'camel',
  'candy', 'canoe', 'cargo', 'carol', 'cedar', 'chalk', 'charm', 'chess', 'chief', 'chili', 'cider', 'cinema', 'civic', 'clay', 'cliff', 'clock',
  'cloud', 'clover', 'coast', 'cobra', 'cocoa', 'comet', 'coral', 'cotton', 'crane', 'crown', 'cubic', 'curry', 'daisy', 'dance', 'delta', 'denim',
  'depot', 'diary', 'disco', 'dolphin', 'donut', 'dragon', 'dream', 'drift', 'eagle', 'earth', 'echo', 'elbow', 'elder', 'ember', 'empire', 'falcon',
  'fable', 'fancy', 'feast', 'fern', 'ferry', 'fiber', 'field', 'flame', 'flint', 'flora', 'flute', 'focus', 'forest', 'fossil', 'fox', 'frost',
  'fruit', 'galaxy', 'garden', 'garlic', 'gecko', 'ginger', 'glacier', 'globe', 'glory', 'grape', 'gravy', 'green', 'grove', 'guava', 'guitar', 'harbor',
  'hazel', 'heron', 'honey', 'horizon', 'hotel', 'house', 'igloo', 'indigo', 'iris', 'island', 'ivory', 'jade', 'jasmine', 'jelly', 'jewel', 'jolly',
  'jungle', 'kayak', 'kettle', 'kiwi', 'koala', 'ladder', 'lagoon', 'lantern', 'laser', 'lemon', 'lilac', 'lily', 'lime', 'linen', 'lion', 'llama',
  'lotus', 'lunar', 'magnet', 'mango', 'maple', 'marble', 'meadow', 'melon', 'mercury', 'mint', 'mirror', 'mocha', 'monsoon', 'moose', 'motor', 'muffin',
  'nectar', 'needle', 'nickel', 'noble', 'north', 'nutmeg', 'oasis', 'ocean', 'olive', 'omega', 'onion', 'opal', 'orange', 'orbit', 'orchid', 'otter',
  'paddle', 'panda', 'paper', 'parrot', 'peach', 'pearl', 'pebble', 'pepper', 'piano', 'pilot', 'pine', 'planet', 'plum', 'polar', 'pony', 'puzzle',
  'quartz', 'quest', 'quiet', 'radar', 'radio', 'rain', 'raven', 'river', 'robin', 'rocket', 'rose', 'ruby', 'saffron', 'sail', 'salsa', 'scarf',
  'shell', 'silver', 'sky', 'smile', 'solar', 'spark', 'spice', 'spring', 'star', 'stone', 'storm', 'sugar', 'summer', 'sunny', 'swan', 'table',
  'tango', 'tea', 'temple', 'thunder', 'tiger', 'timber', 'toast', 'topaz', 'tulip', 'turtle', 'velvet', 'violet', 'walnut', 'whale', 'willow', 'zebra',
];

/** A uniform random integer in [0, n), without modulo bias. */
function randomBelow(n: number, rng: (a: Uint32Array) => Uint32Array): number {
  const limit = Math.floor(0x1_0000_0000 / n) * n;
  const buf = new Uint32Array(1);
  for (;;) {
    rng(buf);
    const v = buf[0] ?? limit;
    if (v < limit) return v % n;
  }
}

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

export function generatePassphrase(rng: (a: Uint32Array) => Uint32Array = (a) => crypto.getRandomValues(a)): string {
  const words = Array.from({ length: 4 }, () => cap(WORDS[randomBelow(WORDS.length, rng)] ?? ''));
  return `${words.join('-')}-${String(randomBelow(100, rng)).padStart(2, '0')}`;
}
