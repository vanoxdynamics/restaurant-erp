import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { backupSqliteDatabase, exportCatalogCsv } from './backup';
import { FashionStore } from './db';
import { localDateStr } from '../src/core/receipt';
import { printHtmlDocument } from './print';

let db: DatabaseSync;
let store: FashionStore;
let dbFilePath = '';

function staffById(userId: string) {
  const user = store.listStaff(true).find((s) => s.id === userId && s.is_active);
  if (!user) throw new Error('Active staff user not found');
  return user;
}

function registerIpc(): void {
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:update', (_e, patch) => store.updateSettings(patch));

  ipcMain.handle('staff:list', (_e, includeInactive) => store.listStaff(includeInactive));
  ipcMain.handle('staff:verifyPin', (_e, pin, roles) => store.verifyStaffPin(pin, roles));
  ipcMain.handle('staff:create', (_e, fullName, role, pin) => store.createStaff(fullName, role, pin));
  ipcMain.handle('staff:updatePin', (_e, userId, newPin) => store.updateStaffPin(userId, newPin));
  ipcMain.handle('staff:setActive', (_e, userId, active) => store.setStaffActive(userId, active));

  ipcMain.handle('catalog:categories', () => store.listCategories());
  ipcMain.handle('catalog:createCategory', (_e, name) => store.createCategory(name));
  ipcMain.handle('catalog:products', (_e, search, categoryId, includeInactive) =>
    store.listProducts(search, categoryId, includeInactive),
  );
  ipcMain.handle('catalog:lookup', (_e, code) => store.lookupVariantByCode(code));
  ipcMain.handle('catalog:createProduct', (_e, input) => store.createProductWithGrid(input));
  ipcMain.handle('catalog:importCsv', (_e, csvText, userId) => store.importCatalogCsv(csvText, userId));

  ipcMain.handle('stock:receivePurchase', (_e, input, userId) => store.receivePurchase(input, userId));
  ipcMain.handle('stock:adjust', (_e, input) => store.adjustStock(input));
  ipcMain.handle('stock:movements', (_e, variantId, limit) => store.listStockMovements(variantId, limit));

  ipcMain.handle('customers:upsert', (_e, name, phone, gstin) => store.upsertCustomer(name, phone, gstin));
  ipcMain.handle('customers:findByPhone', (_e, phone) => store.findCustomerByPhone(phone));
  ipcMain.handle('credits:get', (_e, code) => store.getStoreCredit(code));

  ipcMain.handle('shifts:getOpen', (_e, userId) => store.getOpenShift(userId));
  ipcMain.handle('shifts:preview', () => store.getNextDayPreview());
  ipcMain.handle('shifts:open', (_e, userId, openingCash) => store.openShift(userId, openingCash));
  ipcMain.handle('shifts:close', (_e, shiftId, closingCash) => store.closeShift(shiftId, closingCash));

  ipcMain.handle('sales:create', (_e, input, cashierId) => store.createSale(input, staffById(cashierId)));
  ipcMain.handle('sales:get', (_e, saleId) => store.getSale(saleId));
  ipcMain.handle('sales:search', (_e, query, onDate, limit) => store.searchSales(query, onDate, limit));
  ipcMain.handle('returns:create', (_e, input, userId) => store.createReturn(input, staffById(userId)));

  ipcMain.handle('reports:day', (_e, businessDate) => store.getDayReport(businessDate));
  ipcMain.handle('reports:history', (_e, limit, includeZero) => store.listDayHistory(limit, includeZero));
  ipcMain.handle('print:html', (_e, html) => printHtmlDocument(html));

  ipcMain.handle('system:paths', () => ({
    dbPath: dbFilePath,
    userData: app.getPath('userData'),
  }));

  ipcMain.handle('system:backupDb', async () => {
    const stamp = localDateStr();
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Save Fashion ERP Database Backup',
      defaultPath: path.join(app.getPath('documents'), `vanox-fashion-backup-${stamp}.db`),
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    });
    if (canceled || !filePath) return { saved: false };
    backupSqliteDatabase(db, filePath);
    return { saved: true, filePath };
  });

  ipcMain.handle('system:exportCsv', async () => {
    const stamp = localDateStr();
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: 'Export Catalog & Stock CSV',
      defaultPath: path.join(app.getPath('documents'), `vanox-fashion-catalog-${stamp}.csv`),
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    });
    if (canceled || !filePath) return { saved: false };
    fs.writeFileSync(filePath, exportCatalogCsv(store), 'utf8');
    return { saved: true, filePath };
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1080,
    minHeight: 700,
    title: 'Vanox Fashion — Offline POS & ERP',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL ?? (!app.isPackaged ? 'http://127.0.0.1:5185' : null);
  if (devUrl && !fs.existsSync(path.join(__dirname, '../../dist/index.html'))) {
    void win.loadURL(devUrl);
  } else if (process.env.NODE_ENV === 'development' && devUrl) {
    void win.loadURL(devUrl);
  } else {
    const distHtml = path.join(__dirname, '../../dist/index.html');
    if (fs.existsSync(distHtml)) {
      void win.loadFile(distHtml);
    } else {
      void win.loadURL('http://127.0.0.1:5185');
    }
  }
}

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  dbFilePath = path.join(dataDir, 'fashion-erp.db');
  db = new DatabaseSync(dbFilePath);
  store = new FashionStore(db);

  registerIpc();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    db?.close();
    app.quit();
  }
});
