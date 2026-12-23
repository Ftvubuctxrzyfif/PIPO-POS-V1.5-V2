const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('arDesktop', {
  isDesktop: true,
  openDataFolder: () => ipcRenderer.invoke('ar:open-data-folder'),
  printToPdf: (defaultName) => ipcRenderer.invoke('ar:print-to-pdf', defaultName),
  listPrinters: () => ipcRenderer.invoke('ar:list-printers'),
  printHtml: (payload) => ipcRenderer.invoke('ar:print-html', payload),
  saveHtmlAsPdf: (payload) => ipcRenderer.invoke('ar:save-html-pdf', payload),
});
