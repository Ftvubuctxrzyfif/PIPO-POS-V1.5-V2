import React, { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, Barcode, DollarSign, Edit, Eye, History, PackagePlus, Plus, Printer, Search, SlidersHorizontal, Trash2, Wrench, X } from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner.ts';
import { formatDateTime, formatMoney } from '../i18n/index.ts';
import { Modal } from '../components/Modal.tsx';
import { BarcodeSvg } from '../components/BarcodeView.tsx';
import { BrandLogo, BrandSelect } from '../components/BrandBadge.tsx';
import { CategoryIcon } from '../components/CategoryIcon.tsx';
import { PriceEditModal, type PriceEditTarget } from '../components/PriceEditModal.tsx';
import { OpeningStockModal } from '../components/OpeningStockModal.tsx';
import { SECTION_ACCENTS } from '../lib/accents.ts';

export const SparePartsPage: React.FC = () => {
  const { api, settings, lang, t, toast, can, openLabelPrint } = useApp();
  const [parts, setParts] = useState<any[]>([]);
  const [categories, setCategories] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [brands, setBrands] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [qualityFilter, setQualityFilter] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [priceTarget, setPriceTarget] = useState<PriceEditTarget | null>(null);
  const [openingOpen, setOpeningOpen] = useState(false);
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState<any>({});
  const [adjPart, setAdjPart] = useState<any | null>(null);
  const [adjForm, setAdjForm] = useState({ movement_type: 'adjustment_in', quantity: 1, reason: '' });
  const [showArchived, setShowArchived] = useState(false);
  const [viewing, setViewing] = useState<any | null>(null);
  const [viewingMovements, setViewingMovements] = useState<any[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<any[]>([]);
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);

  const openHistory = async () => {
    setHistoryOpen(true);
    try {
      const rows = await api('/api/inventory/movements?item_type=spare_part');
      setHistoryRows(Array.isArray(rows) ? rows : []);
    } catch {
      setHistoryRows([]);
    }
  };

  const openView = async (sp: any) => {
    setViewing(sp);
    setViewingMovements([]);
    try {
      const rows = await api(`/api/inventory/movements?item_type=spare_part&item_id=${sp.id}`);
      setViewingMovements(Array.isArray(rows) ? rows : []);
    } catch {
      setViewingMovements([]);
    }
  };

  const load = useCallback(async (query = q, qual = qualityFilter, cat = catFilter, arch = showArchived) => {
    try {
      const catParam = cat ? `&category_id=${encodeURIComponent(cat)}` : '';
      const archParam = arch ? '&include_archived=1' : '';
      const [p, c, s, b] = await Promise.all([
        api(`/api/spare-parts?q=${encodeURIComponent(query)}&quality=${encodeURIComponent(qual)}${catParam}${archParam}`),
        api('/api/categories?type=spare_part'),
        api('/api/suppliers').catch(() => []),
        api('/api/brands').catch(() => []),
      ]);
      setParts(p);
      setCategories(c);
      setSuppliers(s);
      setBrands(b);
    } catch {
      // ignore
    }
  }, [api, q, qualityFilter, catFilter, showArchived]);

  useEffect(() => {
    load('', '', '', false);
  }, []);

  useBarcodeScanner((code) => {
    setQ(code);
    load(code, qualityFilter, catFilter);
  }, !showModal && !adjPart);

  const openNew = async () => {
    setEditing(null);
    let gen = { barcode: '', format: settings.default_barcode_format || 'CODE128' };
    try {
      gen = await api('/api/barcode/generate', {
        method: 'POST',
        body: JSON.stringify({ format: settings.default_barcode_format || 'CODE128', prefix: 'PRT' }),
      });
    } catch {
      // ignore
    }
    setForm({
      name: '',
      barcode: gen.barcode,
      barcode_format: gen.format,
      category_id: '',
      compatible_brand: '',
      compatible_model: '',
      quality: 'original',
      color: '',
      purchase_price: 0,
      selling_price: 0,
      available_qty: 0,
      damaged_qty: 0,
      min_stock: 2,
      supplier_id: '',
      shelf_location: '',
      notes: '',
    });
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editing) {
        await api(`/api/spare-parts/${editing.id}`, { method: 'PUT', body: JSON.stringify(form) });
      } else {
        await api('/api/spare-parts', { method: 'POST', body: JSON.stringify(form) });
      }
      toast(t('save') + ' ✓', 'success');
      setShowModal(false);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Wrench className={`w-5 h-5 ${SECTION_ACCENTS.spare_parts.icon}`} />
          <h2 className="text-xl font-bold text-slate-900">{t('nav_spare_parts')}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.size > 0 && (
            <button
              onClick={() => {
                const chosen = parts.filter((sp) => selectedIds.has(sp.id));
                openLabelPrint(
                  chosen.map((sp) => ({
                    name: sp.name,
                    barcode: sp.barcode,
                    format: sp.barcode_format || 'CODE128',
                    price: sp.selling_price,
                    copies: 1,
                  }))
                );
              }}
              className="btn-secondary text-blue-700 border-blue-200 bg-blue-50"
            >
              <Printer className="w-4 h-4" />
              <span>{t('printSelected')} ({selectedIds.size})</span>
            </button>
          )}
          <button type="button" onClick={openHistory} className="btn-secondary">
            <History className="w-4 h-4" />
            <span>{t('stockHistory')}</span>
          </button>
          {can('spare_parts.manage') && (
            <>
              <button onClick={() => setOpeningOpen(true)} className="btn-secondary">
                <PackagePlus className="w-4 h-4" />
                <span>{t('openingStock')}</span>
              </button>
              <button
                onClick={openNew}
                className="flex items-center gap-1.5 px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg"
              >
                <Plus className="w-4 h-4" />
                <span>{t('addSparePart')}</span>
              </button>
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3" />
          <input
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              load(e.target.value, qualityFilter, catFilter);
            }}
            placeholder={t('searchPlaceholder')}
            className="w-full ps-9 pe-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
          />
        </div>
        <select
          value={catFilter}
          onChange={(e) => {
            setCatFilter(e.target.value);
            load(q, qualityFilter, e.target.value);
          }}
          className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
        >
          <option value="">{t('allCategories')}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        <select
          value={qualityFilter}
          onChange={(e) => {
            setQualityFilter(e.target.value);
            load(q, e.target.value, catFilter);
          }}
          className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm"
        >
          <option value="">{t('quality')}: {t('all')}</option>
          {(['original', 'oem', 'compatible', 'refurbished', 'used'] as const).map((qual) => (
            <option key={qual} value={qual}>{t(`q_${qual}`)}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer px-1">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => {
              const checked = e.target.checked;
              setShowArchived(checked);
              load(q, qualityFilter, catFilter, checked);
            }}
          />
          <span>{t('showArchived')}</span>
        </label>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="w-9 px-3 py-2.5 text-center">
                  <input
                    type="checkbox"
                    checked={parts.length > 0 && selectedIds.size === parts.length}
                    onChange={() =>
                      setSelectedIds(
                        selectedIds.size === parts.length && parts.length > 0
                          ? new Set()
                          : new Set(parts.map((sp) => sp.id))
                      )
                    }
                  />
                </th>
                <th className="px-4 py-2.5 text-start">{t('name')}</th>
                <th className="px-4 py-2.5 text-start">{t('category')}</th>
                <th className="px-4 py-2.5 text-start">{t('manufacturerBrand')}</th>
                <th className="px-4 py-2.5 text-start">{t('quality')}</th>
                <th className="px-4 py-2.5 text-start">{t('barcode')}</th>
                <th className="px-4 py-2.5 text-end">{t('availableQty')}</th>
                <th className="px-4 py-2.5 text-end">{t('reservedQty')}</th>
                <th className="px-4 py-2.5 text-end">{t('damagedQty')}</th>
                <th className="px-4 py-2.5 text-end">{t('sellingPrice')}</th>
                <th className="px-4 py-2.5 text-end">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {parts.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
                </tr>
              ) : (
                parts.map((sp) => (
                  <tr key={sp.id} className={`hover:bg-slate-50 ${sp.status === 'inactive' ? 'opacity-65' : ''}`}>
                    <td className="px-3 py-2.5 text-center">
                      <input
                        type="checkbox"
                        checked={selectedIds.has(sp.id)}
                        onChange={() =>
                          setSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(sp.id)) next.delete(sp.id);
                            else next.add(sp.id);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <CategoryIcon name={sp.category_name} productType="spare_part" className="w-4 h-4 shrink-0" />
                        <div>
                          <div className="font-semibold text-slate-900">
                            {sp.name}
                            {sp.status === 'inactive' && (
                              <span className="ms-2 px-1.5 py-0.5 text-[10px] rounded bg-slate-200 text-slate-600">{t('archived')}</span>
                            )}
                          </div>
                          {sp.shelf_location && <div className="text-xs text-slate-500">{sp.shelf_location}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600">{sp.category_name || '-'}</td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">
                      <div className="flex items-center gap-1.5">
                        {sp.compatible_brand ? <BrandLogo brand={sp.compatible_brand} size="xs" /> : null}
                        <span>{sp.compatible_brand || '-'}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-xs">{t(`q_${sp.quality}`)}</td>
                    <td className="px-4 py-2.5 font-mono-num text-xs text-slate-600">{sp.barcode}</td>
                    <td className={`px-4 py-2.5 text-end font-mono-num font-bold ${sp.available_qty <= 0 ? 'text-red-700' : sp.available_qty <= sp.min_stock ? 'text-amber-700' : 'text-emerald-700'}`}>
                      {sp.available_qty}
                    </td>
                    <td className="px-4 py-2.5 text-end font-mono-num text-blue-700 font-semibold">{sp.reserved_qty}</td>
                    <td className="px-4 py-2.5 text-end font-mono-num text-red-600">{sp.damaged_qty}</td>
                    <td className="px-4 py-2.5 text-end font-mono-num font-semibold">
                      <div>{formatMoney(sp.selling_price, settings.currency, lang)}</div>
                      {(sp.batch_count || 0) > 1 && sp.batch_min_cost !== sp.batch_max_cost && (
                        <div className="text-[10px] font-normal text-blue-600">{sp.batch_count} {t('stockBatch')}</div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-end">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => openView(sp)}
                          title={t('viewDetails')}
                          className="p-1.5 rounded hover:bg-amber-50 text-amber-700"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() =>
                            openLabelPrint([
                              { name: sp.name, barcode: sp.barcode, format: sp.barcode_format || 'CODE128', price: sp.selling_price, copies: 1 },
                            ])
                          }
                          title={t('printLabels')}
                          aria-label={t('printLabels')}
                          className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                        >
                          <Barcode className="w-4 h-4" />
                        </button>
                        {can('spare_parts.manage') && (
                          <>
                            <button
                              onClick={() =>
                                setPriceTarget({
                                  item_type: 'spare_part',
                                  id: sp.id,
                                  name: sp.name,
                                  purchase_price: sp.purchase_price,
                                  selling_price: sp.selling_price,
                                  batch_count: sp.batch_count,
                                  batch_min_cost: sp.batch_min_cost,
                                  batch_max_cost: sp.batch_max_cost,
                                  batch_avg_cost: sp.batch_avg_cost,
                                })
                              }
                              title={t('editPrices')}
                              className="p-1.5 rounded hover:bg-emerald-50 text-emerald-700"
                            >
                              <DollarSign className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => {
                                setAdjPart(sp);
                                setAdjForm({ movement_type: 'adjustment_in', quantity: 1, reason: '' });
                              }}
                              title={t('adjustStock')}
                              aria-label={t('adjustStock')}
                              className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                            >
                              <SlidersHorizontal className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => {
                                setEditing(sp);
                                setForm({ ...sp, category_id: sp.category_id || '', supplier_id: sp.supplier_id || '' });
                                setShowModal(true);
                              }}
                              title={t('edit')}
                              aria-label={t('edit')}
                              className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            {sp.status === 'inactive' ? (
                              <button
                                type="button"
                                title={t('restore')}
                                onClick={async () => {
                                  try {
                                    await api(`/api/spare-parts/${sp.id}/restore`, { method: 'POST' });
                                    toast(t('savedSuccessfully'), 'success');
                                    load();
                                  } catch (err) {
                                    toast(err instanceof Error ? err.message : 'Restore failed', 'error');
                                  }
                                }}
                                className="p-1.5 rounded hover:bg-emerald-50 text-emerald-700"
                              >
                                <ArchiveRestore className="w-4 h-4" />
                              </button>
                            ) : confirmDelId === sp.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      const res = await api(`/api/spare-parts/${sp.id}`, { method: 'DELETE' });
                                      toast(res?.deactivated ? t('archiveNotice') : t('savedSuccessfully'), 'success');
                                      setConfirmDelId(null);
                                      load();
                                    } catch (err) {
                                      toast(err instanceof Error ? err.message : 'Delete failed', 'error');
                                      setConfirmDelId(null);
                                    }
                                  }}
                                  className="px-2 py-1 text-xs font-medium bg-red-600 text-white rounded hover:bg-red-700"
                                >
                                  {t('confirm')}
                                </button>
                                <button type="button" onClick={() => setConfirmDelId(null)} className="p-1 rounded hover:bg-slate-200 text-slate-600">
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                title={t('delete')}
                                onClick={() => setConfirmDelId(sp.id)}
                                className="p-1.5 rounded hover:bg-red-50 text-red-600"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add/Edit Modal */}
      <Modal open={showModal} onClose={() => setShowModal(false)} title={editing ? t('edit') : t('addSparePart')} size="lg">
        <form onSubmit={handleSave} className="space-y-3 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('name')} *</label>
              <input required value={form.name || ''} onChange={(e) => setForm({ ...form, name: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('manufacturerBrand')}</label>
              <BrandSelect
                value={form.compatible_brand || ''}
                onChange={(val) => setForm({ ...form, compatible_brand: val })}
                brands={brands}
                allowEmpty
                emptyLabel="—"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('quality')}</label>
              <select value={form.quality || 'original'} onChange={(e) => setForm({ ...form, quality: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                {(['original', 'oem', 'compatible', 'refurbished', 'used'] as const).map((qual) => (
                  <option key={qual} value={qual}>{t(`q_${qual}`)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('category')}</label>
              <select value={form.category_id || ''} onChange={(e) => setForm({ ...form, category_id: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('barcode')}</label>
              <div className="flex gap-1.5 min-w-0">
                <input value={form.barcode || ''} onChange={(e) => setForm({ ...form, barcode: e.target.value })} className="flex-1 min-w-0 w-0 px-2.5 py-2 border border-slate-300 rounded-lg font-mono-num" />
                <select value={form.barcode_format || 'CODE128'} onChange={(e) => setForm({ ...form, barcode_format: e.target.value })} className="shrink-0 px-2 py-2 border border-slate-300 rounded-lg bg-white text-xs">
                  <option value="CODE128">128</option>
                  <option value="EAN13">EAN-13</option>
                  <option value="EAN8">EAN-8</option>
                </select>
                {!editing && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await api('/api/barcode/generate', {
                          method: 'POST',
                          body: JSON.stringify({ format: form.barcode_format || 'CODE128', prefix: 'PRT' }),
                        });
                        setForm((f: any) => ({ ...f, barcode: res.barcode, barcode_format: res.format || f.barcode_format }));
                      } catch (err) {
                        toast(err instanceof Error ? err.message : 'Failed to generate barcode', 'error');
                      }
                    }}
                    className="shrink-0 px-2.5 py-2 bg-slate-100 hover:bg-slate-200 rounded-lg text-xs font-medium whitespace-nowrap"
                  >
                    {t('generateBarcode')}
                  </button>
                )}
              </div>
            </div>
            {form.barcode && (
              <div className="sm:col-span-2 flex justify-center py-2 bg-slate-50 border border-slate-200 rounded-lg">
                <BarcodeSvg value={form.barcode} format={form.barcode_format || 'CODE128'} height={34} />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('purchasePrice')}</label>
              <input type="number" min={0} step="0.01" value={form.purchase_price ?? 0} onChange={(e) => setForm({ ...form, purchase_price: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('sellingPrice')}</label>
              <input type="number" min={0} step="0.01" value={form.selling_price ?? 0} onChange={(e) => setForm({ ...form, selling_price: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            {!editing && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">{t('availableQty')}</label>
                <input type="number" min={0} value={form.available_qty ?? 0} onChange={(e) => setForm({ ...form, available_qty: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('minStock')}</label>
              <input type="number" min={0} value={form.min_stock ?? 2} onChange={(e) => setForm({ ...form, min_stock: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('shelfLocation')}</label>
              <input value={form.shelf_location || ''} onChange={(e) => setForm({ ...form, shelf_location: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('supplier')}</label>
              <select value={form.supplier_id || ''} onChange={(e) => setForm({ ...form, supplier_id: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
                <option value="">—</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('save')}</button>
          </div>
        </form>
      </Modal>

      {/* Adjust Spare Part Modal */}
      <Modal open={Boolean(adjPart)} onClose={() => setAdjPart(null)} title={`${t('adjustStock')} — ${adjPart?.name || ''}`}>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api(`/api/spare-parts/${adjPart.id}/adjust`, {
                method: 'POST',
                body: JSON.stringify(adjForm),
              });
              toast('Spare part stock updated.', 'success');
              setAdjPart(null);
              load();
            } catch (err) {
              toast(err instanceof Error ? err.message : 'Failed', 'error');
            }
          }}
          className="space-y-3 text-sm"
        >
          <select value={adjForm.movement_type} onChange={(e) => setAdjForm({ ...adjForm, movement_type: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white">
            <option value="adjustment_in">{t('stockIn')}</option>
            <option value="damaged">{t('damaged')}</option>
            <option value="lost">{t('lost')}</option>
            <option value="adjustment_out">{t('stockOut')}</option>
          </select>
          <input type="number" min={1} required value={adjForm.quantity} onChange={(e) => setAdjForm({ ...adjForm, quantity: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num" />
          <input required placeholder={t('reason')} value={adjForm.reason} onChange={(e) => setAdjForm({ ...adjForm, reason: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setAdjPart(null)} className="px-4 py-2 bg-slate-100 rounded-lg">{t('cancel')}</button>
            <button type="submit" className="px-4 py-2 bg-blue-700 text-white rounded-lg font-medium">{t('confirm')}</button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(viewing)} onClose={() => setViewing(null)} title={viewing?.name || ''} size="sm">
        {viewing && (
          <div className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div><div className="text-slate-500">{t('name')}</div><div className="font-semibold">{viewing.name}</div></div>
              <div><div className="text-slate-500">{t('category')}</div><div className="font-semibold">{viewing.category_name || '—'}</div></div>
              <div><div className="text-slate-500">{t('manufacturerBrand')}</div><div className="font-semibold flex items-center gap-1">{viewing.compatible_brand && <BrandLogo brand={viewing.compatible_brand} size="xs" />}{viewing.compatible_brand || '—'}</div></div>
              <div><div className="text-slate-500">{t('quality')}</div><div className="font-semibold">{t(`q_${viewing.quality}`)}</div></div>
              <div><div className="text-slate-500">{t('availableQty')}</div><div className="font-mono-num font-bold">{viewing.available_qty}</div></div>
              <div><div className="text-slate-500">{t('reservedQty')} / {t('damagedQty')}</div><div className="font-mono-num">{viewing.reserved_qty} / {viewing.damaged_qty}</div></div>
              <div><div className="text-slate-500">{t('purchasePrice')}</div><div className="font-mono-num">{formatMoney(viewing.purchase_price, settings.currency, lang)}</div></div>
              <div><div className="text-slate-500">{t('sellingPrice')}</div><div className="font-mono-num font-bold text-blue-700">{formatMoney(viewing.selling_price, settings.currency, lang)}</div></div>
              <div className="col-span-2"><div className="text-slate-500">{t('barcode')}</div><div className="font-mono-num">{viewing.barcode}</div></div>
            </div>
            <div className="border-t border-slate-100 pt-2.5 space-y-1.5">
              <div className="text-xs font-semibold text-slate-700">{t('stockHistory')}</div>
              {viewingMovements.length === 0 ? (
                <div className="text-xs text-slate-400">{t('noData')}</div>
              ) : (
                <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg text-[11px]">
                  {viewingMovements.slice(0, 20).map((m) => (
                    <div key={m.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-800 truncate">{m.movement_type}{m.reason ? ` — ${m.reason}` : ''}</div>
                        <div className="text-slate-400 font-mono-num">
                          {formatDateTime(m.created_at, lang).date} {formatDateTime(m.created_at, lang).time}
                        </div>
                      </div>
                      <span className={`font-mono-num font-bold shrink-0 ${m.quantity_change > 0 ? 'text-emerald-700' : m.quantity_change < 0 ? 'text-red-700' : 'text-slate-500'}`}>
                        {m.quantity_change > 0 ? `+${m.quantity_change}` : m.quantity_change}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              {can('spare_parts.manage') && (
                <button type="button" onClick={() => { setEditing(viewing); setForm({ ...viewing, category_id: viewing.category_id || '', supplier_id: viewing.supplier_id || '' }); setShowModal(true); setViewing(null); }} className="btn-secondary">
                  {t('edit')}
                </button>
              )}
              <button type="button" onClick={() => setViewing(null)} className="btn-primary">{t('close')}</button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={historyOpen} onClose={() => setHistoryOpen(false)} title={`${t('nav_spare_parts')} — ${t('stockHistory')}`} size="lg">
        <div className="overflow-x-auto max-h-[60vh]">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 sticky top-0">
              <tr>
                <th className="px-3 py-2 text-start">{t('date')}</th>
                <th className="px-3 py-2 text-start">{t('name')}</th>
                <th className="px-3 py-2 text-start">{t('productType')}</th>
                <th className="px-3 py-2 text-end">{t('qty')}</th>
                <th className="px-3 py-2 text-start">{t('reason')}</th>
                <th className="px-3 py-2 text-start">{t('responsible')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {historyRows.length === 0 ? (
                <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">{t('noData')}</td></tr>
              ) : historyRows.map((m) => (
                <tr key={m.id}>
                  <td className="px-3 py-2 font-mono-num text-slate-600 whitespace-nowrap">{formatDateTime(m.created_at, lang).date} {formatDateTime(m.created_at, lang).time}</td>
                  <td className="px-3 py-2 font-medium text-slate-900">{m.item_name}</td>
                  <td className="px-3 py-2 font-mono-num">{m.movement_type}</td>
                  <td className={`px-3 py-2 text-end font-mono-num font-bold whitespace-nowrap ${m.quantity_change > 0 ? 'text-emerald-700' : m.quantity_change < 0 ? 'text-red-700' : 'text-slate-500'}`}>
                    {m.quantity_change > 0 ? `+${m.quantity_change}` : m.quantity_change} ({m.previous_qty}→{m.new_qty})
                  </td>
                  <td className="px-3 py-2 text-slate-600">{m.reason}</td>
                  <td className="px-3 py-2 text-slate-600">{m.user_name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Modal>

      <PriceEditModal
        target={priceTarget}
        onClose={() => setPriceTarget(null)}
        onSaved={() => load(q, qualityFilter, catFilter)}
      />
      <OpeningStockModal
        open={openingOpen}
        onClose={() => setOpeningOpen(false)}
        onSaved={() => load(q, qualityFilter, catFilter)}
        defaultItemType="spare_part"
      />
    </div>
  );
};
