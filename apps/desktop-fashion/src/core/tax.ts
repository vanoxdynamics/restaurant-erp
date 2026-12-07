import type { TaxMode } from '../types';

export interface SlabRule {
  lowRate: number;      // e.g. 5
  slabPricePaise: number; // e.g. 250000 (Rs 2,500.00)
  highRate: number;     // e.g. 18
  inclusive: boolean;
}

export interface SaleLineTaxIn {
  quantity: number;
  unitPricePaise: number;
  lineDiscountPaise: number;
  taxMode: TaxMode;
  fixedRate?: number | null;
}

export interface ComputedTaxLine {
  grossPaise: number;
  lineDiscountPaise: number;
  discountPaise: number; // line discount + allocated share of bill discount
  taxRate: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  lineTotalPaise: number;
}

export interface ComputedInvoice {
  lines: ComputedTaxLine[];
  subtotalPaise: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  roundOffPaise: number;
  grandTotalPaise: number;
}

const TEN_THOUSAND = 10000n;

/**
 * Exact BigInt half-up division for non-negative numerators and positive denominators.
 * Matches Python `Decimal(..., ROUND_HALF_UP)` to the paisa without floating-point drift.
 */
function roundHalfUpDiv(num: bigint, den: bigint): number {
  if (den <= 0n) throw new Error('Denominator must be positive');
  if (num < 0n) throw new Error('Numerator must be non-negative');
  return Number((num * 2n + den) / (2n * den));
}

function toBps(ratePercent: number): bigint {
  if (!Number.isFinite(ratePercent) || ratePercent < 0) {
    throw new Error('Tax rate must be a non-negative number');
  }
  return BigInt(Math.round(ratePercent * 100));
}

/**
 * Split `amountPaise` across `weightsPaise` proportionally, rounding half-up to paise.
 * Any rounding remainder goes to the largest weight (first of equals), so shares sum to `amountPaise`.
 */
export function allocateDiscount(amountPaise: number, weightsPaise: number[]): number[] {
  const total = weightsPaise.reduce((acc, w) => acc + w, 0);
  if (amountPaise === 0 || total === 0) {
    return weightsPaise.map(() => 0);
  }
  const shares = weightsPaise.map((w) => roundHalfUpDiv(BigInt(amountPaise) * BigInt(w), BigInt(total)));
  const remainder = amountPaise - shares.reduce((acc, s) => acc + s, 0);
  if (remainder !== 0 && shares.length > 0) {
    let largestIdx = 0;
    for (let i = 1; i < weightsPaise.length; i++) {
      if ((weightsPaise[i] ?? 0) > (weightsPaise[largestIdx] ?? 0)) {
        largestIdx = i;
      }
    }
    shares[largestIdx] = (shares[largestIdx] ?? 0) + remainder;
  }
  return shares;
}

/**
 * Exact unrounded comparison: is piece value (after discounts, ex-tax at lowRate if inclusive) <= slabPricePaise?
 */
export function chooseSlabRate(netPaise: number, quantity: number, rule: SlabRule): number {
  const lhs = BigInt(netPaise) * TEN_THOUSAND;
  if (rule.inclusive) {
    const lowBps = toBps(rule.lowRate);
    const rhs = BigInt(rule.slabPricePaise) * BigInt(quantity) * (TEN_THOUSAND + lowBps);
    return lhs <= rhs ? rule.lowRate : rule.highRate;
  }
  const rhs = BigInt(rule.slabPricePaise) * BigInt(quantity) * TEN_THOUSAND;
  return lhs <= rhs ? rule.lowRate : rule.highRate;
}

/**
 * Compute per-line GST and invoice totals following Indian apparel slab GST rules.
 */
export function computeApparelInvoice(
  lines: SaleLineTaxIn[],
  billDiscountPaise: number,
  rule: SlabRule,
  roundToRupee: boolean,
): ComputedInvoice {
  if (lines.length === 0) {
    throw new Error('Cannot compute an empty invoice');
  }

  const grosses = lines.map((l) => {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      throw new Error('Quantities must be whole pieces above zero');
    }
    if (!Number.isInteger(l.unitPricePaise) || l.unitPricePaise < 0) {
      throw new Error('Unit price must be a non-negative whole paise amount');
    }
    return l.unitPricePaise * l.quantity;
  });

  const nets = lines.map((l, idx) => {
    const gross = grosses[idx]!;
    if (!Number.isInteger(l.lineDiscountPaise) || l.lineDiscountPaise < 0 || l.lineDiscountPaise > gross) {
      throw new Error('Line discount must be between 0 and line amount');
    }
    return gross - l.lineDiscountPaise;
  });

  const netSum = nets.reduce((acc, n) => acc + n, 0);
  if (!Number.isInteger(billDiscountPaise) || billDiscountPaise < 0 || billDiscountPaise > netSum) {
    throw new Error('Bill discount must be between 0 and invoice net total');
  }

  const shares = allocateDiscount(billDiscountPaise, nets);

  const computedLines: ComputedTaxLine[] = lines.map((line, idx) => {
    const gross = grosses[idx]!;
    const net = nets[idx]!;
    const share = shares[idx] ?? 0;
    const afterDiscount = net - share;

    let rate: number;
    if (line.taxMode === 'fixed') {
      if (line.fixedRate == null) {
        throw new Error('Fixed-rate product has no GST rate');
      }
      rate = line.fixedRate;
    } else {
      rate = chooseSlabRate(afterDiscount, line.quantity, rule);
    }

    const rateBps = toBps(rate);
    let taxablePaise: number;
    let totalTaxPaise: number;
    if (rule.inclusive) {
      taxablePaise = roundHalfUpDiv(BigInt(afterDiscount) * TEN_THOUSAND, TEN_THOUSAND + rateBps);
      totalTaxPaise = afterDiscount - taxablePaise;
    } else {
      taxablePaise = afterDiscount;
      totalTaxPaise = roundHalfUpDiv(BigInt(afterDiscount) * rateBps, TEN_THOUSAND);
    }

    const cgstPaise = roundHalfUpDiv(BigInt(totalTaxPaise), 2n);
    const sgstPaise = totalTaxPaise - cgstPaise;
    const lineTotalPaise = taxablePaise + cgstPaise + sgstPaise;

    return {
      grossPaise: gross,
      lineDiscountPaise: line.lineDiscountPaise,
      discountPaise: line.lineDiscountPaise + share,
      taxRate: rate,
      taxablePaise,
      cgstPaise,
      sgstPaise,
      lineTotalPaise,
    };
  });

  const subtotalPaise = computedLines.reduce((acc, l) => acc + l.grossPaise, 0);
  const discountPaise = computedLines.reduce((acc, l) => acc + l.discountPaise, 0);
  const taxablePaise = computedLines.reduce((acc, l) => acc + l.taxablePaise, 0);
  const cgstPaise = computedLines.reduce((acc, l) => acc + l.cgstPaise, 0);
  const sgstPaise = computedLines.reduce((acc, l) => acc + l.sgstPaise, 0);
  const exactTotalPaise = computedLines.reduce((acc, l) => acc + l.lineTotalPaise, 0);

  const grandTotalPaise = roundToRupee
    ? roundHalfUpDiv(BigInt(exactTotalPaise), 100n) * 100
    : exactTotalPaise;

  return {
    lines: computedLines,
    subtotalPaise,
    discountPaise,
    taxablePaise,
    cgstPaise,
    sgstPaise,
    roundOffPaise: grandTotalPaise - exactTotalPaise,
    grandTotalPaise,
  };
}
