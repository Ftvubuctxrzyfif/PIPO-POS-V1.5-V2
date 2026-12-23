const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const { pathToFileURL } = require('node:url');

// Prevent multiple instances from causing SQLite lock conflicts
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let mainWindow = null;
let serverUrl = '';

function findFreePort(startPort = 34210) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', () => {
      resolve(findFreePort(0));
    });
    server.listen(startPort, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 34210;
      server.close(() => resolve(port));
    });
  });
}

async function startLocalBackend() {
  const userDataDir = path.join(app.getPath('appData'), 'AR Mobile Shop');
  fs.mkdirSync(userDataDir, { recursive: true });

  const port = await findFreePort(34210);
  process.env.NODE_ENV = 'production';
  process.env.PORT = String(port);
  process.env.BIND_HOST = '127.0.0.1';
  process.env.AR_DATA_DIR = userDataDir;

  const bundledServer = path.join(__dirname, '..', 'dist-server', 'server.mjs');
  await import(pathToFileURL(bundledServer).href);

  // Wait until health endpoint responds
  const healthUrl = `http://127.0.0.1:${port}/api/health`;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(healthUrl);
      if (res.ok) {
        serverUrl = `http://127.0.0.1:${port}`;
        return { serverUrl, userDataDir };
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Local PIPO mobilePOS database server failed to start.');
}

function createWindow(url) {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    title: 'PIPO mobilePOS',
    icon: path.join(__dirname, '..', 'public', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.loadURL(url);

  // Block external navigation away from local app
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

// Desktop helper IPCs
ipcMain.handle('ar:open-data-folder', async () => {
  const userDataDir = path.join(app.getPath('appData'), 'AR Mobile Shop');
  await shell.openPath(userDataDir);
  return userDataDir;
});

ipcMain.handle('ar:print-to-pdf', async (_evt, defaultName) => {
  if (!mainWindow) return { ok: false };
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName || 'PIPO-mobilePOS-Document.pdf',
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  const pdfBuffer = await mainWindow.webContents.printToPDF({ printBackground: true });
  fs.writeFileSync(result.filePath, pdfBuffer);
  return { ok: true, filePath: result.filePath };
});

ipcMain.handle('ar:list-printers', async () => {
  if (!mainWindow) return [];
  try {
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers.map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: Boolean(p.isDefault),
      status: p.status,
    }));
  } catch {
    return [];
  }
});

function createPrintWindow(html) {
  return new Promise((resolve, reject) => {
    const printWin = new BrowserWindow({
      show: false,
      width: 900,
      height: 700,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(String(html || ''))}`;
    printWin.webContents.once('did-finish-load', () => resolve(printWin));
    printWin.webContents.once('did-fail-load', (_e, _code, desc) => {
      printWin.destroy();
      reject(new Error(desc || 'Failed to load print document'));
    });
    printWin.loadURL(dataUrl);
  });
}

ipcMain.handle('ar:print-html', async (_evt, payload) => {
  const { html, deviceName, silent = false, pageSize } = payload || {};
  let printWin = null;
  try {
    printWin = await createPrintWindow(html);
    const options = {
      silent: Boolean(silent && deviceName),
      printBackground: true,
      margins: { marginType: 'none' },
    };
    if (deviceName) options.deviceName = String(deviceName);
    if (pageSize && typeof pageSize === 'object' && pageSize.width && pageSize.height) {
      // Electron expects microns
      options.pageSize = {
        width: Math.round(Number(pageSize.width) * 1000),
        height: Math.round(Number(pageSize.height) * 1000),
      };
    }
    const result = await new Promise((resolve) => {
      printWin.webContents.print(options, (success, failureReason) => {
        resolve({ ok: Boolean(success), error: failureReason || '' });
      });
    });
    return result;
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
  }
});

ipcMain.handle('ar:save-html-pdf', async (_evt, payload) => {
  if (!mainWindow) return { ok: false };
  const { html, defaultName, pageSize } = payload || {};
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: defaultName || 'PIPO-mobilePOS-Document.pdf',
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  let printWin = null;
  try {
    printWin = await createPrintWindow(html);
    const pdfOptions = { printBackground: true };
    if (pageSize && typeof pageSize === 'object' && pageSize.width && pageSize.height) {
      pdfOptions.pageSize = {
        width: Number(pageSize.width) / 25.4,
        height: Number(pageSize.height) / 25.4,
      };
    }
    const pdfBuffer = await printWin.webContents.printToPDF(pdfOptions);
    fs.writeFileSync(result.filePath, pdfBuffer);
    return { ok: true, filePath: result.filePath };
  } catch (err) {
    return { ok: false, error: String(err) };
  } finally {
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
  }
});

app.whenReady().then(async () => {
  try {
    const { serverUrl: url } = await startLocalBackend();
    createWindow(url);
  } catch (err) {
    dialog.showErrorBox('PIPO mobilePOS — Startup Error', String(err));
    app.quit();
  }
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('before-quit', () => {
  // Emit SIGINT so Express closes SQLite WAL cleanly
  process.emit('SIGINT');
});
