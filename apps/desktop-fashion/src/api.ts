import type {
  CatalogVariantHit,
  Category,
  Customer,
  DayHistoryItem,
  DayPreview,
  DayReport,
  Product,
  PurchaseInput,
  ReturnCreateInput,
  Sale,
  SaleCreateInput,
  SaleReturn,
  Shift,
  ShopSettings,
  StaffRole,
  StaffUser,
  StockMovement,
  StoreCredit,
  TaxMode,
} from './types';

export interface FashionBridge {
  getSettings: () => Promise<ShopSettings>;
  updateSettings: (patch: Partial<ShopSettings>) => Promise<ShopSettings>;

  listStaff: (includeInactive?: boolean) => Promise<StaffUser[]>;
  verifyPin: (pin: string, requiredRoles?: StaffRole[]) => Promise<StaffUser>;
  createStaff: (fullName: string, role: StaffRole, pin: string) => Promise<StaffUser>;
  updateStaffPin: (userId: string, newPin: string) => Promise<void>;
  setStaffActive: (userId: string, active: boolean) => Promise<void>;

  listCategories: () => Promise<Category[]>;
  createCategory: (name: string) => Promise<Category>;
  listProducts: (search?: string, categoryId?: string, includeInactive?: boolean) => Promise<Product[]>;
  lookupCode: (code: string) => Promise<CatalogVariantHit | null>;
  createProductWithGrid: (input: {
    category_id: string;
    name: string;
    brand?: string | null;
    style_code?: string | null;
    hsn_code?: string | null;
    tax_mode: TaxMode;
    fixed_tax_rate?: number | null;
    season?: string | null;
    sizes: string[];
    colours: string[];
    mrp_paise?: number | null;
    price_paise: number;
    cost_paise?: number | null;
    opening_stock?: number;
    user_id: string;
  }) => Promise<Product>;
  importCsv: (
    csvText: string,
    userId: string,
  ) => Promise<{ createdProducts: number; createdVariants: number; updatedVariants: number; errors: string[] }>;

  receivePurchase: (input: PurchaseInput, userId: string) => Promise<{ id: string; total_cost_paise: number }>;
  adjustStock: (input: {
    variant_id: string;
    mode: 'count' | 'delta';
    value: number;
    reason: string;
    user_id: string;
  }) => Promise<number>;
  listMovements: (variantId?: string, limit?: number) => Promise<StockMovement[]>;

  upsertCustomer: (name: string, phone: string, gstin?: string | null) => Promise<Customer>;
  findCustomerByPhone: (phone: string) => Promise<Customer | null>;
  getStoreCredit: (code: string) => Promise<StoreCredit | null>;

  getOpenShift: (userId?: string) => Promise<Shift | null>;
  getDayPreview: () => Promise<DayPreview>;
  openShift: (userId: string, openingCashPaise?: number) => Promise<Shift>;
  closeShift: (shiftId: string, closingCashPaise?: number | null) => Promise<Shift>;

  createSale: (input: SaleCreateInput, cashierId: string) => Promise<Sale>;
  getSale: (saleId: string) => Promise<Sale | null>;
  searchSales: (query?: string, onDate?: string, limit?: number) => Promise<Sale[]>;
  createReturn: (input: ReturnCreateInput, userId: string) => Promise<SaleReturn>;

  getDayReport: (businessDate?: string) => Promise<DayReport>;
  listDayHistory: (limit?: number, includeZeroActivity?: boolean) => Promise<DayHistoryItem[]>;
  printHtml: (html: string) => Promise<{ printed: boolean }>;
  backupDatabase: () => Promise<{ saved: boolean; filePath?: string }>;
  exportCatalogCsv: () => Promise<{ saved: boolean; filePath?: string }>;
  getDataPaths: () => Promise<{ dbPath: string; userData: string }>;
}

declare global {
  interface Window {
    fashionPos?: FashionBridge;
  }
}

export function bridge(): FashionBridge {
  if (!window.fashionPos) {
    throw new Error('Desktop bridge unavailable. Run inside Electron (pnpm --filter @restaurant-erp/desktop-fashion dev).');
  }
  return window.fashionPos;
}
