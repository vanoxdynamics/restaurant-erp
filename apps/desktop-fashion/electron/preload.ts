import { contextBridge, ipcRenderer } from 'electron';

const api = {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  updateSettings: (patch: unknown) => ipcRenderer.invoke('settings:update', patch),

  listStaff: (includeInactive?: boolean) => ipcRenderer.invoke('staff:list', includeInactive),
  verifyPin: (pin: string, requiredRoles?: string[]) => ipcRenderer.invoke('staff:verifyPin', pin, requiredRoles),
  createStaff: (fullName: string, role: string, pin: string) => ipcRenderer.invoke('staff:create', fullName, role, pin),
  updateStaffPin: (userId: string, newPin: string) => ipcRenderer.invoke('staff:updatePin', userId, newPin),
  setStaffActive: (userId: string, active: boolean) => ipcRenderer.invoke('staff:setActive', userId, active),

  listCategories: () => ipcRenderer.invoke('catalog:categories'),
  createCategory: (name: string) => ipcRenderer.invoke('catalog:createCategory', name),
  listProducts: (search?: string, categoryId?: string, includeInactive?: boolean) =>
    ipcRenderer.invoke('catalog:products', search, categoryId, includeInactive),
  lookupCode: (code: string) => ipcRenderer.invoke('catalog:lookup', code),
  createProductWithGrid: (input: unknown) => ipcRenderer.invoke('catalog:createProduct', input),
  importCsv: (csvText: string, userId: string) => ipcRenderer.invoke('catalog:importCsv', csvText, userId),

  receivePurchase: (input: unknown, userId: string) => ipcRenderer.invoke('stock:receivePurchase', input, userId),
  adjustStock: (input: unknown) => ipcRenderer.invoke('stock:adjust', input),
  listMovements: (variantId?: string, limit?: number) => ipcRenderer.invoke('stock:movements', variantId, limit),

  upsertCustomer: (name: string, phone: string, gstin?: string | null) =>
    ipcRenderer.invoke('customers:upsert', name, phone, gstin),
  findCustomerByPhone: (phone: string) => ipcRenderer.invoke('customers:findByPhone', phone),
  getStoreCredit: (code: string) => ipcRenderer.invoke('credits:get', code),

  getOpenShift: (userId?: string) => ipcRenderer.invoke('shifts:getOpen', userId),
  getDayPreview: () => ipcRenderer.invoke('shifts:preview'),
  openShift: (userId: string, openingCashPaise?: number) => ipcRenderer.invoke('shifts:open', userId, openingCashPaise),
  closeShift: (shiftId: string, closingCashPaise?: number | null) =>
    ipcRenderer.invoke('shifts:close', shiftId, closingCashPaise),

  createSale: (input: unknown, cashierId: string) => ipcRenderer.invoke('sales:create', input, cashierId),
  getSale: (saleId: string) => ipcRenderer.invoke('sales:get', saleId),
  searchSales: (query?: string, onDate?: string, limit?: number) => ipcRenderer.invoke('sales:search', query, onDate, limit),
  createReturn: (input: unknown, userId: string) => ipcRenderer.invoke('returns:create', input, userId),

  getDayReport: (businessDate?: string) => ipcRenderer.invoke('reports:day', businessDate),
  listDayHistory: (limit?: number, includeZeroActivity?: boolean) =>
    ipcRenderer.invoke('reports:history', limit, includeZeroActivity),
  printHtml: (html: string) => ipcRenderer.invoke('print:html', html),
  backupDatabase: () => ipcRenderer.invoke('system:backupDb'),
  exportCatalogCsv: () => ipcRenderer.invoke('system:exportCsv'),
  getDataPaths: () => ipcRenderer.invoke('system:paths'),
};

contextBridge.exposeInMainWorld('fashionPos', api);

export type FashionPosApi = typeof api;
