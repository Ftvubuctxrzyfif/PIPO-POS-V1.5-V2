import React, { useEffect, useRef, useState } from 'react';
import { FileDown, Printer, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatDateTime, formatMoney } from '../i18n/index.ts';
import {
  type DesktopPrinter,
  getDesktopBridge,
  listAvailablePrinters,
  printElementDocument,
  saveElementAsPdf,
} from '../lib/print.ts';
import { BarcodeSvg } from './BarcodeView.tsx';

export const DocumentPrintModal: React.FC = () => {
  const { printDoc, closePrint, settings, lang, dir, t, toast } = useApp();
  const printRootRef = useRef<HTMLDivElement | null>(null);
  const [paperSize, setPaperSize] = useState<'58mm' | '80mm' | 'A4'>(
    printDoc?.paperSize || settings.default_paper_size || '80mm'
  );
  const [printers, setPrinters] = useState<DesktopPrinter[]>([]);
  const [selectedPrinter, setSelectedPrinter] = useState('');
  const [zoom, setZoom] = useState(1);
  const [busy, setBusy] = useState(false);

  const isDesktop = Boolean(getDesktopBridge());

  useEffect(() => {
    if (printDoc) {
      setPaperSize(printDoc.paperSize || settings.default_paper_size || '80mm');
      setZoom(1);
      if (isDesktop) {
        listAvailablePrinters().then((list) => {
          setPrinters(list);
          const def = list.find((p) => p.isDefault);
          if (def && !selectedPrinter) setSelectedPrinter(def.name);
        });
      }
    }
  }, [printDoc, settings.default_paper_size, isDesktop]);

  if (!printDoc) return null;

  const isThermal = paperSize === '58mm' || paperSize === '80mm';
  const widthClass =
    paperSize === '58mm'
      ? 'w-[58mm] text-[10px]'
      : paperSize === '80mm'
        ? 'w-[80mm] text-[11px]'
        : 'w-full max-w-[210mm] text-[12px]';
  const pageCss =
    paperSize === '58mm'
      ? 'size: 58mm auto; margin: 2mm;'
      : paperSize === '80mm'
        ? 'size: 80mm auto; margin: 2mm;'
        : 'size: A4 portrait; margin: 10mm;';
  const bodyWidthCss = paperSize === '58mm' ? '58mm' : paperSize === '80mm' ? '80mm' : '190mm';
  const pageSizeMm =
    paperSize === '58mm'
      ? { width: 58, height: 220 }
      : paperSize === '80mm'
        ? { width: 80, height: 260 }
        : { width: 210, height: 297 };

  const { date, time } = formatDateTime(printDoc.date, lang);
  const storeName = (settings.store_name || '').trim();
  const hasCustomStoreName = storeName.length > 0 && storeName.toLowerCase() !== 'pipo mobilepos';

  const handlePrint = async () => {
    setBusy(true);
    try {
      const res = await printElementDocument(printRootRef.current, {
        title: `${printDoc.title} - ${printDoc.docNo}`,
        dir,
        pageCss,
        bodyWidthCss,
        deviceName: selectedPrinter || undefined,
        silent: false,
        pageSizeMm,
      });
      if (!res.ok && res.error) {
        toast(res.error, 'error');
      } else {
        toast(t('printingStarted'), 'success');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSavePdf = async () => {
    if (!isDesktop) {
      await handlePrint();
      return;
    }
    setBusy(true);
    try {
      const safeNo = String(printDoc.docNo || 'document').replace(/[^a-zA-Z0-9_-]/g, '_');
      const res = await saveElementAsPdf(printRootRef.current, {
        title: `${printDoc.title} - ${printDoc.docNo}`,
        defaultName: `${safeNo}.pdf`,
        dir,
        pageCss,
        bodyWidthCss,
        pageSizeMm,
      });
      if (res.ok && res.filePath) {
        toast(t('pdfSaved'), 'success');
      } else if (!res.canceled && res.error) {
        toast(res.error, 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-900/60 p-4">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-5xl max-h-[94vh] flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-slate-200 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <h3 className="text-base font-semibold text-slate-900 truncate">{printDoc.title}</h3>
            <span className="font-mono-num text-xs text-slate-500 shrink-0">{printDoc.docNo}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs">
              {(['58mm', '80mm', 'A4'] as const).map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setPaperSize(sz)}
                  className={`px-2.5 py-1 rounded font-medium ${
                    paperSize === sz ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 bg-slate-100 rounded-lg p-1 text-xs">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.15).toFixed(2))))}
                className="p-1 rounded hover:bg-white text-slate-700"
                aria-label="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="w-10 text-center font-mono-num text-slate-700">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(1.6, Number((z + 0.15).toFixed(2))))}
                className="p-1 rounded hover:bg-white text-slate-700"
                aria-label="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={closePrint}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
              aria-label={t('close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto p-6 bg-slate-100 flex justify-center items-start">
          <div style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}>
            <div
              ref={printRootRef}
              id="ar-print-root"
              dir={dir}
              className={`bg-white text-slate-950 shadow-sm border border-slate-200 ${widthClass} ${
                isThermal ? 'p-3' : 'p-8'
              }`}
            >
              {/* Header: PIPO mobilePOS branding + Store Name displayed distinctly */}
              <div className="flex flex-col items-center text-center border-b border-dashed border-slate-400 pb-3 mb-3">
                <div className="flex items-center justify-center gap-2 mb-1.5">
                  <img
                    src="/icon.png"
                    alt="PIPO mobilePOS"
                    className={`${isThermal ? 'h-8 w-8' : 'h-10 w-10'} object-contain rounded-lg`}
                  />
                  {settings.store_logo && (
                    <img
                      src={settings.store_logo}
                      alt={storeName || 'Store'}
                      className={`${isThermal ? 'h-8' : 'h-10'} w-auto max-w-[120px] object-contain rounded-lg`}
                    />
                  )}
                </div>
                <div className={`${isThermal ? 'text-sm' : 'text-xl'} font-bold tracking-tight text-slate-950`}>
                  {hasCustomStoreName ? storeName : 'PIPO mobilePOS'}
                </div>
                {hasCustomStoreName && (
                  <div className="text-[0.78em] font-semibold uppercase tracking-wider text-slate-500 mt-0.5">
                    PIPO mobilePOS
                  </div>
                )}
                {settings.store_address && <div className="text-[0.9em] text-slate-700 mt-0.5">{settings.store_address}</div>}
                {(settings.store_phone || settings.store_email) && (
                  <div className="text-[0.88em] text-slate-700 font-mono-num">
                    {[settings.store_phone, settings.store_email].filter(Boolean).join(' · ')}
                  </div>
                )}
                {settings.store_tax_id && (
                  <div className="text-[0.82em] text-slate-600 font-mono-num">{settings.store_tax_id}</div>
                )}
                {settings.store_extra_info && (
                  <div className="text-[0.82em] text-slate-600">{settings.store_extra_info}</div>
                )}
              </div>

              {/* Document Title & Metadata */}
              <div className="text-center font-bold uppercase tracking-wide border-b border-slate-300 pb-1.5 mb-2.5">
                {printDoc.title}
              </div>

              <div className={isThermal ? 'space-y-1 text-[0.9em] mb-3' : 'grid grid-cols-2 gap-x-3 gap-y-1 text-[0.9em] mb-3'}>
                <div className={isThermal ? 'flex items-center justify-between gap-2' : ''}>
                  <span className="text-slate-500">{t('invoiceNo')}: </span>
                  <span dir="ltr" className="font-mono-num font-semibold inline-block">{printDoc.docNo}</span>
                </div>
                <div className={isThermal ? 'flex items-center justify-between gap-2' : 'text-end'}>
                  <span className="text-slate-500">{t('date')}: </span>
                  <span dir="auto" className="inline-block whitespace-nowrap">
                    {date} {time}
                  </span>
                </div>
                {printDoc.partyName && (
                  <div className={isThermal ? 'flex items-center justify-between gap-2' : ''}>
                    <span className="text-slate-500">{printDoc.partyLabel || t('customer')}: </span>
                    <span className="font-semibold">{printDoc.partyName}</span>
                  </div>
                )}
                {printDoc.partyPhone && (
                  <div className={isThermal ? 'flex items-center justify-between gap-2' : 'text-end'}>
                    <span className="text-slate-500">{t('phone')}: </span>
                    <span dir="ltr" className="font-mono-num inline-block whitespace-nowrap">{printDoc.partyPhone}</span>
                  </div>
                )}
                {printDoc.partyAddress && (
                  <div className={isThermal ? '' : 'col-span-2'}>
                    <span className="text-slate-500">{t('address')}: </span>
                    <span>{printDoc.partyAddress}</span>
                  </div>
                )}
                {printDoc.docType === 'sale' ? (
                  <div className={isThermal ? 'flex items-center justify-between gap-2' : 'col-span-2'}>
                    <span className="text-slate-500">{t('soldBy')}: </span>
                    <span dir="auto" className="font-semibold">
                      {printDoc.staffName?.trim() || t('notRecorded')}
                    </span>
                  </div>
                ) : printDoc.docType === 'purchase' ? (
                  <div className={isThermal ? 'flex items-center justify-between gap-2' : 'col-span-2'}>
                    <span className="text-slate-500">{t('recordedBy')}: </span>
                    <span dir="auto" className="font-semibold">
                      {printDoc.staffName?.trim() || t('notRecorded')}
                    </span>
                  </div>
                ) : printDoc.staffName ? (
                  <div className={isThermal ? 'flex items-center justify-between gap-2' : 'col-span-2'}>
                    <span className="text-slate-500">{t('responsible')}: </span>
                    <span dir="auto">{printDoc.staffName}</span>
                  </div>
                ) : null}
                {printDoc.metaFields?.map((mf, i) => (
                  <div key={i} className={isThermal ? 'flex justify-between gap-2' : ''}>
                    <span className="text-slate-500 shrink-0">{mf.label}: </span>
                    <span dir="auto" className="font-medium break-words text-end">{mf.value}</span>
                  </div>
                ))}
              </div>

              {/* Line Items Table */}
              {printDoc.items && printDoc.items.length > 0 && (
                <table className={`w-full border-collapse border-t border-b border-slate-400 ${isThermal ? 'text-[0.82em]' : 'text-[0.9em]'} mb-3`}>
                  <thead>
                    <tr className="border-b border-slate-300 text-start">
                      <th className="py-1.5 pe-1.5 text-start font-semibold">{t('name')}</th>
                      <th className="py-1.5 px-1 text-center font-semibold w-7">{t('qty')}</th>
                      <th className="py-1.5 ps-1.5 pe-2 text-end font-semibold whitespace-nowrap">{t('price')}</th>
                      <th className="py-1.5 ps-1.5 text-end font-semibold whitespace-nowrap">{t('total')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {printDoc.items.map((item, idx) => (
                      <tr key={idx} className="border-b border-dashed border-slate-200 last:border-b-0 align-top">
                        <td className="py-1.5 pe-1.5">
                          <div className="font-medium leading-tight">{item.name}</div>
                          {item.meta && (
                            <div dir="auto" className="text-[0.84em] text-slate-600 break-words mt-0.5 leading-snug">{item.meta}</div>
                          )}
                          {item.discount ? (
                            <div className="text-[0.8em] text-slate-600 mt-0.5">
                              {t('discount')}: <span dir="ltr" className="inline-block">-{formatMoney(item.discount, settings.currency, lang)}</span>
                            </div>
                          ) : null}
                        </td>
                        <td className="py-1.5 px-1 text-center font-mono-num whitespace-nowrap">{item.qty}</td>
                        <td className="py-1.5 ps-1.5 pe-2 text-end font-mono-num whitespace-nowrap">
                          <span dir="ltr" className="inline-block">
                            {item.unitPrice.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US', {
                              minimumFractionDigits: 2,
                            })}
                          </span>
                        </td>
                        <td className="py-1.5 ps-1.5 text-end font-mono-num font-semibold whitespace-nowrap">
                          <span dir="ltr" className="inline-block">
                            {item.total.toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-US', {
                              minimumFractionDigits: 2,
                            })}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              {/* Totals Block */}
              {printDoc.totals && printDoc.totals.length > 0 && (
                <div className="space-y-1 text-[0.95em] border-b border-dashed border-slate-400 pb-3 mb-3">
                  {printDoc.totals.map((row, idx) => (
                    <div
                      key={idx}
                      className={`flex items-center justify-between gap-2 ${
                        row.bold ? 'text-[1.15em] font-bold border-t border-slate-300 pt-1.5 mt-1' : ''
                      }`}
                    >
                      <span>{row.label}</span>
                      <span dir="ltr" className="font-mono-num whitespace-nowrap">{row.value}</span>
                    </div>
                  ))}
                </div>
              )}

              {printDoc.notes && (
                <div className="text-[0.86em] text-slate-700 mb-2 whitespace-pre-wrap">
                  <span className="font-semibold">{t('notes')}: </span>
                  {printDoc.notes}
                </div>
              )}

              {printDoc.warrantyText && (
                <div className="text-[0.85em] border border-slate-300 rounded p-2 mb-2 bg-slate-50">
                  <span className="font-semibold">{t('nav_warranties')}: </span>
                  {printDoc.warrantyText}
                </div>
              )}

              {/* Document Barcode for quick re-lookup */}
              <div className="flex flex-col items-center my-2">
                <BarcodeSvg value={printDoc.docNo} format="CODE128" height={28} width={1.2} fontSize={9} />
              </div>

              {/* Footer & Policies */}
              <div className="text-center text-[0.8em] text-slate-600 space-y-1 border-t border-dashed border-slate-300 pt-2">
                {settings.return_policy && <div dir="auto">{settings.return_policy}</div>}
                {settings.warranty_policy && <div dir="auto">{settings.warranty_policy}</div>}
                {settings.receipt_footer && (
                  <div dir="auto" className="font-semibold text-slate-800 pt-1">{settings.receipt_footer}</div>
                )}
                <div className="text-[0.85em] text-slate-400 pt-1">{t('poweredBy')}</div>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-t border-slate-200 bg-white no-print">
          <div className="flex items-center gap-2 text-xs">
            {isDesktop && printers.length > 0 && (
              <>
                <span className="text-slate-500 font-medium">{t('printer')}:</span>
                <select
                  value={selectedPrinter}
                  onChange={(e) => setSelectedPrinter(e.target.value)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-800 max-w-[240px]"
                >
                  <option value="">{t('systemDefaultPrinter')}</option>
                  {printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.displayName || p.name}
                      {p.isDefault ? ' ★' : ''}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={closePrint}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200"
            >
              {t('close')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleSavePdf}
              className="flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 border border-slate-300 bg-white rounded-lg hover:bg-slate-50 disabled:opacity-60"
            >
              <FileDown className="w-4 h-4" />
              <span>{t('savePdf')}</span>
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handlePrint}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60"
            >
              <Printer className="w-4 h-4" />
              <span>{t('print')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
