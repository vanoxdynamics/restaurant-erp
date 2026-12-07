import { BrowserWindow } from 'electron';

export async function printHtmlDocument(html: string): Promise<{ printed: boolean }> {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await new Promise((resolve) => {
      win.webContents.print({ silent: false, printBackground: true }, (success) => {
        resolve({ printed: success });
      });
    });
  } finally {
    if (!win.isDestroyed()) win.close();
  }
}
