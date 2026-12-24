import type { ItemUnit, OfflinePackDetails } from '@repo/api-client';

/** One line of a sale made without the server. Money is in whole paise; quantities have at most 3 decimals. */
export interface OfflineLine {
  item_id: string;
  variant_id?: string;
  name: string;
  variant_name?: string;
  modifiers: { id: string; name: string; price_paise: number }[];
  unit: ItemUnit;
  hsn?: string;
  quantity: number;
  unit_price_paise: number;
  tax_rate_percent: number;
  line_total_paise: number;
}

export interface OfflineTotals {
  subtotal_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  grand_total_paise: number;
}

export type OfflineTender = 'cash' | 'upi' | 'card';

/** A sale as it was made and printed. It never changes after it is saved; only `sent` is filled in later. */
export interface OfflineSale extends OfflineTotals {
  client_sale_id: string;
  bill_number: string;
  /** The branch it was made at: a device moved to another business must never hand its sales to that business. */
  branch_id: string;
  sold_at: string;
  cashier_id: string;
  cashier_name: string;
  lease: string;
  lines: OfflineLine[];
  payment: { mode: OfflineTender; reference?: string; received_paise?: number };
  /** What the bill was printed with, so a reprint is the same even after the shop's details change. */
  pack: OfflinePack;
  /** Set once the server has it (or has refused to read it). */
  sent?: { at: string; result: 'stored' | 'review' | 'unreadable' };
}

export type OfflinePack = OfflinePackDetails;
