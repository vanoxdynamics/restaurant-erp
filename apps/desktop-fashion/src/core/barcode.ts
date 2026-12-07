const L_PATTERNS = [
  '0001101', '0011001', '0010011', '0111101', '0100011',
  '0110001', '0101111', '0111011', '0110111', '0001011',
] as const;

const R_PATTERNS = L_PATTERNS.map((p) =>
  p.split('').map((b) => (b === '0' ? '1' : '0')).join(''),
);

const G_PATTERNS = R_PATTERNS.map((p) => p.split('').reverse().join(''));

const PARITIES = [
  'LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG',
  'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL',
] as const;

export function ean13CheckDigit(twelve: string): string {
  if (!/^\d{12}$/.test(twelve)) {
    throw new Error('EAN-13 body must be exactly 12 digits');
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(twelve[i]) * (i % 2 === 1 ? 3 : 1);
  }
  return String((10 - (sum % 10)) % 10);
}

export function isEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === code[12];
}

/** Generate in-store EAN-13 starting with reserved prefix `29`. */
export function buildInStoreEan13(sequence: number): string {
  const body = `29${String(sequence).padStart(10, '0')}`;
  return `${body}${ean13CheckDigit(body)}`;
}

export function ean13Modules(code: string): string {
  if (!isEan13(code)) {
    throw new Error(`Invalid EAN-13 code: ${code}`);
  }
  const firstDigit = Number(code[0]);
  const parity = PARITIES[firstDigit]!;
  let left = '';
  for (let i = 0; i < 6; i++) {
    const digit = Number(code[i + 1]);
    left += parity[i] === 'L' ? L_PATTERNS[digit] : G_PATTERNS[digit];
  }
  let right = '';
  for (let i = 7; i < 13; i++) {
    right += R_PATTERNS[Number(code[i])];
  }
  return `101${left}01010${right}101`;
}

export function ean13Svg(code: string): string {
  const modules = ean13Modules(code);
  const quiet = 11;
  const height = 48;
  const width = modules.length + quiet * 2;
  const rects: string[] = [];
  let i = 0;
  while (i < modules.length) {
    if (modules[i] === '1') {
      let j = i;
      while (j < modules.length && modules[j] === '1') j++;
      rects.push(`<rect x="${quiet + i}" y="0" width="${j - i}" height="${height}"/>`);
      i = j;
    } else {
      i++;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height + 11}" shape-rendering="crispEdges" class="barcode">` +
    `<rect width="${width}" height="${height + 11}" fill="#fff"/>` +
    `<g fill="#000">${rects.join('')}</g>` +
    `<text x="${width / 2}" y="${height + 9}" font-family="monospace" font-size="9" text-anchor="middle" fill="#000">${code}</text>` +
    `</svg>`
  );
}
