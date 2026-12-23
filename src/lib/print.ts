export interface DesktopPrinter {
  name: string;
  displayName: string;
  isDefault: boolean;
  status?: number;
}

interface ArDesktopBridge {
  isDesktop?: boolean;
  openDataFolder?: () => Promise<string>;
  printToPdf?: (defaultName?: string) => Promise<{ ok: boolean; filePath?: string; canceled?: boolean }>;
  listPrinters?: () => Promise<DesktopPrinter[]>;
  printHtml?: (payload: {
    html: string;
    deviceName?: string;
    silent?: boolean;
    pageSize?: { width: number; height: number };
  }) => Promise<{ ok: boolean; error?: string }>;
  saveHtmlAsPdf?: (payload: {
    html: string;
    defaultName?: string;
    pageSize?: { width: number; height: number };
  }) => Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }>;
}

export function getDesktopBridge(): ArDesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = (window as unknown as { arDesktop?: ArDesktopBridge }).arDesktop;
  return bridge?.isDesktop ? bridge : null;
}

export async function listAvailablePrinters(): Promise<DesktopPrinter[]> {
  const bridge = getDesktopBridge();
  if (!bridge?.listPrinters) return [];
  try {
    return await bridge.listPrinters();
  } catch {
    return [];
  }
}

/**
 * Builds a clean standalone HTML document from a rendered DOM element
 * with exact @page dimensions, Arabic RTL support, and zero outer UI chrome.
 */
export function buildStandalonePrintHtml(
  element: HTMLElement,
  options: {
    title: string;
    dir: 'ltr' | 'rtl';
    pageCss: string; // e.g. "size: 80mm auto; margin: 2mm;" or "size: A4 portrait; margin: 10mm;"
    bodyWidthCss?: string;
  }
): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const cloned = element.cloneNode(true) as HTMLElement;

  // Absolutize relative asset URLs (e.g., /icon.png) so data: URLs & print iframes load logos reliably
  cloned.querySelectorAll('img').forEach((img) => {
    const src = img.getAttribute('src') || '';
    if (src.startsWith('/')) {
      img.setAttribute('src', `${origin}${src}`);
    }
  });

  // Inline basic Tailwind-equivalent styles already present inside the preview by copying active stylesheets
  const styleTexts: string[] = [];
  if (typeof document !== 'undefined') {
    Array.from(document.styleSheets).forEach((sheet) => {
      try {
        const rules = Array.from(sheet.cssRules || []);
        styleTexts.push(rules.map((r) => r.cssText).join('\n'));
      } catch {
        // Cross-origin stylesheet skipped
      }
    });
  }

  return `<!doctype html>
<html lang="${options.dir === 'rtl' ? 'ar' : 'en'}" dir="${options.dir}">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(options.title)}</title>
<style>
${styleTexts.join('\n')}
@page {
  ${options.pageCss}
}
html, body {
  margin: 0 !important;
  padding: 0 !important;
  background: #ffffff !important;
  color: #000000 !important;
  width: ${options.bodyWidthCss || 'auto'} !important;
  height: auto !important;
  visibility: visible !important;
  -webkit-print-color-adjust: exact !important;
  print-color-adjust: exact !important;
}
body * {
  visibility: visible !important;
}
#ar-print-root {
  position: static !important;
  inset: auto !important;
  margin: 0 auto !important;
  box-shadow: none !important;
  border: none !important;
  width: ${options.bodyWidthCss || '100%'} !important;
  max-width: 100% !important;
}
.no-print {
  display: none !important;
}
</style>
</head>
<body dir="${options.dir}">
${cloned.outerHTML}
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Prints an element cleanly:
 * - In Electron (Windows desktop): uses a dedicated hidden BrowserWindow so the exact
 *   thermal/label/A4 ticket opens in the native Windows print dialog (or prints directly
 *   to the selected printer).
 * - In a standard browser: mounts a hidden same-origin iframe containing only the ticket
 *   with exact @page rules and calls iframe.contentWindow.print().
 */
export async function printElementDocument(
  element: HTMLElement | null,
  options: {
    title: string;
    dir: 'ltr' | 'rtl';
    pageCss: string;
    bodyWidthCss?: string;
    deviceName?: string;
    silent?: boolean;
    pageSizeMm?: { width: number; height: number };
  }
): Promise<{ ok: boolean; error?: string; mode: 'electron' | 'browser' }> {
  if (!element) {
    return { ok: false, error: 'Nothing to print', mode: 'browser' };
  }

  const html = buildStandalonePrintHtml(element, {
    title: options.title,
    dir: options.dir,
    pageCss: options.pageCss,
    bodyWidthCss: options.bodyWidthCss,
  });

  const bridge = getDesktopBridge();
  if (bridge?.printHtml) {
    const res = await bridge.printHtml({
      html,
      deviceName: options.deviceName || undefined,
      silent: Boolean(options.silent && options.deviceName),
      pageSize: options.pageSizeMm,
    });
    return { ok: res.ok, error: res.error, mode: 'electron' };
  }

  // Browser isolated iframe print flow — guarantees only the ticket prints with zero clipping
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      iframe.remove();
      resolve({ ok: false, error: 'Unable to open print frame', mode: 'browser' });
      return;
    }

    doc.open();
    doc.write(html);
    doc.close();

    const cleanup = () => {
      setTimeout(() => iframe.remove(), 500);
    };

    const trigger = () => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
        resolve({ ok: true, mode: 'browser' });
      } catch (err) {
        resolve({ ok: false, error: String(err), mode: 'browser' });
      } finally {
        cleanup();
      }
    };

    // Give images/SVGs one frame to finish loading inside the iframe
    setTimeout(trigger, 150);
  });
}

export async function saveElementAsPdf(
  element: HTMLElement | null,
  options: {
    title: string;
    defaultName: string;
    dir: 'ltr' | 'rtl';
    pageCss: string;
    bodyWidthCss?: string;
    pageSizeMm?: { width: number; height: number };
  }
): Promise<{ ok: boolean; filePath?: string; canceled?: boolean; error?: string }> {
  const bridge = getDesktopBridge();
  if (!element || !bridge?.saveHtmlAsPdf) {
    return { ok: false, error: 'PDF save requires desktop app; use Print -> Save as PDF in browser.' };
  }
  const html = buildStandalonePrintHtml(element, {
    title: options.title,
    dir: options.dir,
    pageCss: options.pageCss,
    bodyWidthCss: options.bodyWidthCss,
  });
  return bridge.saveHtmlAsPdf({
    html,
    defaultName: options.defaultName,
    pageSize: options.pageSizeMm,
  });
}
