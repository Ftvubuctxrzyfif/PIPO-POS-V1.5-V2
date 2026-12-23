import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArchiveRestore,
  BatteryCharging,
  Camera,
  Edit,
  Eye,
  Maximize2,
  Plus,
  Search,
  Smartphone,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext.tsx';
import { formatDateTime, formatMoney } from '../i18n/index.ts';
import { Modal } from './Modal.tsx';
import { BrandLogo, BrandSelect } from './BrandBadge.tsx';
import { PHONE_COLOR_OPTIONS, PHONE_RAM_OPTIONS, PHONE_STORAGE_OPTIONS } from '../lib/specs.ts';

interface PhonePhoto {
  id: number;
  device_id: number;
  filename: string;
  is_main: number;
  created_at: string;
  url: string;
}

interface DeviceRow {
  id: number;
  product_id: number;
  product_name: string;
  brand: string;
  model: string;
  imei: string;
  imei2?: string;
  serial_number?: string;
  color?: string;
  storage?: string;
  ram?: string;
  battery_health?: number | null;
  purchase_price: number;
  selling_price: number;
  status: string;
  archived?: number;
  warranty_months?: number;
  customer_name?: string;
  sale_invoice_no?: string;
  supplier_name?: string;
  main_photo_url?: string | null;
  photos?: PhonePhoto[];
  created_at: string;
}

interface Props {
  products: any[];
  brands: any[];
  onChanged?: () => void;
  externalSearch?: string;
}

export const PhoneDevicesPanel: React.FC<Props> = ({ products, brands, onChanged, externalSearch = '' }) => {
  const { api, settings, lang, t, toast, can } = useApp();
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [q, setQ] = useState(externalSearch);
  const [brandFilter, setBrandFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [storageFilter, setStorageFilter] = useState('');
  const [ramFilter, setRamFilter] = useState('');
  const [sort, setSort] = useState('newest');
  const [showArchived, setShowArchived] = useState(false);
  const [loading, setLoading] = useState(false);

  // Add / Edit modal
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DeviceRow | null>(null);
  const [form, setForm] = useState<any>({
    product_id: '',
    brand: '',
    model: '',
    ram: '',
    storage: '',
    color: '',
    imei: '',
    battery_health: '',
    purchase_price: 0,
    selling_price: 0,
    warranty_months: 12,
    status: 'in_stock',
  });

  // Detail modal with multi-photo manager & history
  const [detail, setDetail] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [confirmDelId, setConfirmDelId] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setQ(externalSearch);
  }, [externalSearch]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (q.trim()) qs.set('q', q.trim());
      if (brandFilter) qs.set('brand', brandFilter);
      if (statusFilter) qs.set('status', statusFilter);
      if (storageFilter) qs.set('storage', storageFilter);
      if (ramFilter) qs.set('ram', ramFilter);
      if (sort) qs.set('sort', sort);
      if (showArchived) qs.set('include_archived', '1');
      const rows = await api<DeviceRow[]>(`/api/devices?${qs.toString()}`);
      setDevices(rows);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load phones', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, q, brandFilter, statusFilter, storageFilter, ramFilter, sort, showArchived, toast]);

  useEffect(() => {
    load();
  }, [load]);

  const openDetail = async (id: number) => {
    setDetailLoading(true);
    try {
      const res = await api(`/api/devices/${id}`);
      const dev = res?.device ? { ...res.device, purchaseHistory: res.purchaseHistory || [], saleHistory: res.saleHistory || [] } : res;
      setDetail(dev);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load phone details', 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  const phoneModels = products.filter((p) => p.product_type === 'phone');

  const openCreate = () => {
    setEditing(null);
    const first = phoneModels[0];
    setForm({
      product_id: first ? String(first.id) : '',
      brand: first?.brand || '',
      model: first?.model || first?.name || '',
      ram: first?.ram || '',
      storage: first?.storage || '',
      color: first?.color || '',
      imei: '',
      battery_health: '',
      purchase_price: first ? first.purchase_price : 0,
      selling_price: first ? first.selling_price : 0,
      warranty_months: first?.warranty_months ?? 12,
      status: 'in_stock',
    });
    setFormOpen(true);
  };

  const openEdit = (d: DeviceRow) => {
    setEditing(d);
    setForm({
      product_id: String(d.product_id),
      brand: d.brand || '',
      model: d.model || '',
      ram: d.ram || '',
      storage: d.storage || '',
      color: d.color || '',
      imei: d.imei || '',
      battery_health: d.battery_health === null || d.battery_health === undefined ? '' : String(d.battery_health),
      purchase_price: d.purchase_price ?? 0,
      selling_price: d.selling_price ?? 0,
      warranty_months: d.warranty_months ?? 0,
      status: d.status || 'in_stock',
    });
    setFormOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const bhRaw = String(form.battery_health ?? '').trim();
    const battery_health =
      bhRaw === '' ? null : Math.max(0, Math.min(100, Math.round(Number(bhRaw))));
    if (bhRaw !== '' && !Number.isFinite(Number(bhRaw))) {
      toast('Battery Health must be a number between 0 and 100.', 'error');
      return;
    }

    try {
      if (editing) {
        await api(`/api/devices/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            imei: form.imei,
            color: form.color,
            storage: form.storage,
            ram: form.ram,
            battery_health,
            purchase_price: Math.max(0, Number(form.purchase_price) || 0),
            selling_price: Math.max(0, Number(form.selling_price) || 0),
            warranty_months: Math.max(0, Number(form.warranty_months) || 0),
            status: form.status,
          }),
        });
        toast(t('savedSuccessfully'), 'success');
        if (detail?.id === editing.id) openDetail(editing.id);
      } else {
        let productId = form.product_id ? Number(form.product_id) : 0;
        if (!productId) {
          // Create underlying phone model automatically from Brand + Model (no redundant generic Name required)
          if (!String(form.brand || '').trim() || !String(form.model || '').trim()) {
            toast(`${t('brand')} & ${t('model')} are required.`, 'error');
            return;
          }
          const createdProd = await api('/api/products', {
            method: 'POST',
            body: JSON.stringify({
              name: `${String(form.brand).trim()} ${String(form.model).trim()}`.trim(),
              product_type: 'phone',
              brand: String(form.brand).trim(),
              model: String(form.model).trim(),
              ram: form.ram || '',
              storage: form.storage || '',
              color: form.color || '',
              purchase_price: Math.max(0, Number(form.purchase_price) || 0),
              selling_price: Math.max(0, Number(form.selling_price) || 0),
              quantity: 0,
              warranty_months: Math.max(0, Number(form.warranty_months) || 0),
            }),
          });
          productId = createdProd.id;
        }
        await api('/api/devices', {
          method: 'POST',
          body: JSON.stringify({
            product_id: productId,
            imei: form.imei,
            color: form.color,
            storage: form.storage,
            ram: form.ram,
            battery_health,
            purchase_price: Math.max(0, Number(form.purchase_price) || 0),
            selling_price: Math.max(0, Number(form.selling_price) || 0),
            warranty_months: Math.max(0, Number(form.warranty_months) || 0),
          }),
        });
        toast(t('savedSuccessfully'), 'success');
      }
      setFormOpen(false);
      await load();
      onChanged?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  };

  const handleDeleteOrArchive = async (id: number) => {
    try {
      const res = await api(`/api/devices/${id}`, { method: 'DELETE' });
      toast(res?.archived ? t('archiveNotice') : 'Phone deleted.', 'success');
      setConfirmDelId(null);
      if (detail?.id === id) {
        if (res?.archived) openDetail(id);
        else setDetail(null);
      }
      await load();
      onChanged?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Action failed', 'error');
      setConfirmDelId(null);
    }
  };

  const handleRestore = async (id: number) => {
    try {
      await api(`/api/devices/${id}/restore`, { method: 'POST' });
      toast(t('savedSuccessfully'), 'success');
      if (detail?.id === id) openDetail(id);
      await load();
      onChanged?.();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Restore failed', 'error');
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (!detail || files.length === 0) return;
    e.target.value = '';
    for (const file of files) {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(file);
      });
      if (!dataUrl) continue;
      try {
        await api(`/api/devices/${detail.id}/photos`, {
          method: 'POST',
          body: JSON.stringify({ data_url: dataUrl }),
        });
      } catch (err) {
        toast(err instanceof Error ? err.message : 'Photo upload failed', 'error');
      }
    }
    toast(t('savedSuccessfully'), 'success');
    await openDetail(detail.id);
    await load();
  };

  const handleSetMainPhoto = async (photoId: number) => {
    if (!detail) return;
    try {
      await api(`/api/devices/${detail.id}/photos/${photoId}/main`, { method: 'PUT' });
      await openDetail(detail.id);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to set main photo', 'error');
    }
  };

  const handleDeletePhoto = async (photoId: number) => {
    if (!detail) return;
    try {
      await api(`/api/devices/${detail.id}/photos/${photoId}`, { method: 'DELETE' });
      await openDetail(detail.id);
      await load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to delete photo', 'error');
    }
  };

  const statusTone = (st: string, archived?: number) => {
    if (archived) return 'bg-slate-200 text-slate-600';
    switch (st) {
      case 'in_stock':
        return 'bg-emerald-50 text-emerald-700';
      case 'sold':
        return 'bg-blue-50 text-blue-700';
      case 'reserved':
        return 'bg-amber-50 text-amber-700';
      case 'defective':
        return 'bg-red-50 text-red-700';
      default:
        return 'bg-slate-100 text-slate-700';
    }
  };

  return (
    <div className="space-y-3">
      {/* Filter & Actions Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={`${t('search')} (${t('brand')}, ${t('model')}, IMEI)...`}
              className="w-full ps-9 pe-3 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <div className="w-40">
            <BrandSelect
              value={brandFilter}
              onChange={setBrandFilter}
              brands={brands}
              allowEmpty
              emptyLabel={t('allBrands')}
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
          >
            <option value="">{t('allStatuses')}</option>
            {(['in_stock', 'sold', 'reserved', 'returned', 'defective', 'supplier_returned'] as const).map((st) => (
              <option key={st} value={st}>
                {t(`st_${st}`)}
              </option>
            ))}
          </select>
          <select
            value={storageFilter}
            onChange={(e) => setStorageFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
          >
            <option value="">{t('storage')}: {t('all')}</option>
            {PHONE_STORAGE_OPTIONS.filter((v) => v !== 'Other').map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
          <select
            value={ramFilter}
            onChange={(e) => setRamFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
          >
            <option value="">{t('ram')}: {t('all')}</option>
            {PHONE_RAM_OPTIONS.filter((v) => v !== 'Other').map((v) => (
              <option key={v} value={v}>{v}</option>
            ))}
          </select>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
          >
            <option value="newest">{t('newest')}</option>
            <option value="price_asc">{t('priceAsc')}</option>
            <option value="price_desc">{t('priceDesc')}</option>
            <option value="brand">{t('brandModel')}</option>
            <option value="battery_desc">{t('batteryDesc')}</option>
          </select>
          <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer px-2">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
            />
            <span>{t('showArchived')}</span>
          </label>
        </div>

        {can('inventory.manage') && (
          <button
            type="button"
            onClick={openCreate}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-sm font-medium rounded-lg shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>{t('addPhone')}</span>
          </button>
        )}
      </div>

      {/* Physical Phones Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
              <tr>
                <th className="px-3 py-2.5 text-start w-16">{t('photos')}</th>
                <th className="px-3 py-2.5 text-start">{t('brand')} / {t('model')}</th>
                <th className="px-3 py-2.5 text-start">{t('specs')}</th>
                <th className="px-3 py-2.5 text-start">{t('imei')}</th>
                <th className="px-3 py-2.5 text-center">{t('batteryHealth')}</th>
                <th className="px-3 py-2.5 text-end">{t('purchasePrice')}</th>
                <th className="px-3 py-2.5 text-end">{t('sellingPrice')}</th>
                <th className="px-3 py-2.5 text-start">{t('status')}</th>
                <th className="px-3 py-2.5 text-end">{t('actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && devices.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-500">{t('loading')}</td>
                </tr>
              ) : devices.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-500">{t('noData')}</td>
                </tr>
              ) : (
                devices.map((d) => (
                  <tr key={d.id} className={`hover:bg-slate-50 ${d.archived ? 'opacity-65' : ''}`}>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => openDetail(d.id)}
                        className="w-11 h-11 rounded-lg border border-slate-200 bg-slate-50 overflow-hidden flex items-center justify-center shrink-0 hover:border-blue-400"
                      >
                        {d.main_photo_url ? (
                          <img src={d.main_photo_url} alt={d.model || d.product_name} className="w-full h-full object-cover" />
                        ) : (
                          <Smartphone className="w-4 h-4 text-slate-400" />
                        )}
                      </button>
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {d.brand && <BrandLogo brand={d.brand} size="md" />}
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {d.model || d.product_name}
                          </div>
                          <div className="text-xs text-slate-500 truncate">{d.brand || '—'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2 text-xs text-slate-700 whitespace-nowrap">
                      {[d.ram, d.storage, d.color].filter(Boolean).join(' / ') || '—'}
                    </td>
                    <td className="px-3 py-2 font-mono-num text-xs">
                      <div className="font-semibold text-slate-900">{d.imei}</div>
                    </td>
                    <td className="px-3 py-2 text-center font-mono-num text-xs">
                      {d.battery_health !== null && d.battery_health !== undefined ? (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded font-semibold ${
                            d.battery_health >= 85
                              ? 'bg-emerald-50 text-emerald-700'
                              : d.battery_health >= 70
                                ? 'bg-amber-50 text-amber-700'
                                : 'bg-red-50 text-red-700'
                          }`}
                        >
                          <BatteryCharging className="w-3 h-3" />
                          {d.battery_health}%
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-end font-mono-num text-xs whitespace-nowrap">
                      {formatMoney(d.purchase_price, settings.currency, lang)}
                    </td>
                    <td className="px-3 py-2 text-end font-mono-num font-semibold whitespace-nowrap">
                      {formatMoney(d.selling_price, settings.currency, lang)}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${statusTone(d.status, d.archived)}`}>
                        {d.archived ? t('archived') : t(`st_${d.status}`)}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-end whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openDetail(d.id)}
                          title={t('viewDetails')}
                          className="p-1.5 rounded hover:bg-blue-50 text-blue-700"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {can('inventory.manage') && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEdit(d)}
                              title={t('edit')}
                              className="p-1.5 rounded hover:bg-slate-200 text-slate-700"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            {d.archived ? (
                              <button
                                type="button"
                                onClick={() => handleRestore(d.id)}
                                title={t('restore')}
                                className="p-1.5 rounded hover:bg-emerald-50 text-emerald-700"
                              >
                                <ArchiveRestore className="w-4 h-4" />
                              </button>
                            ) : confirmDelId === d.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteOrArchive(d.id)}
                                  className="px-2 py-1 text-xs font-medium bg-red-600 text-white rounded hover:bg-red-700"
                                >
                                  {t('confirm')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDelId(null)}
                                  className="p-1 rounded hover:bg-slate-200 text-slate-600"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDelId(d.id)}
                                title={t('delete')}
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

      {/* Add / Edit Physical Phone Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? t('editPhone') : t('addPhone')}
        size="lg"
      >
        <form onSubmit={handleSave} className="space-y-3 text-sm">
          {!editing && phoneModels.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('groupPhones')} ({t('optional')})</label>
              <select
                value={form.product_id}
                onChange={(e) => {
                  const pid = e.target.value;
                  const p = phoneModels.find((m) => String(m.id) === String(pid));
                  setForm((f: any) => ({
                    ...f,
                    product_id: pid,
                    brand: p?.brand || f.brand,
                    model: p?.model || p?.name || f.model,
                    ram: p?.ram || f.ram,
                    storage: p?.storage || f.storage,
                    color: p?.color || f.color,
                    purchase_price: p ? p.purchase_price : f.purchase_price,
                    selling_price: p ? p.selling_price : f.selling_price,
                    warranty_months: p?.warranty_months ?? f.warranty_months,
                  }));
                }}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">+ Create new phone model from Brand &amp; Model</option>
                {phoneModels.map((p) => (
                  <option key={p.id} value={p.id}>
                    {[p.brand, p.model || p.name, p.ram, p.storage, p.color].filter(Boolean).join(' · ')}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {!editing && !form.product_id && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">{t('brand')} *</label>
                  <BrandSelect
                    value={form.brand}
                    onChange={(val) => setForm({ ...form, brand: val })}
                    brands={brands}
                    allowEmpty
                    emptyLabel="—"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">{t('model')} *</label>
                  <input
                    required
                    value={form.model}
                    onChange={(e) => setForm({ ...form, model: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    placeholder="iPhone 15 Pro, Galaxy S24..."
                  />
                </div>
              </>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('ram')}</label>
              <select
                value={form.ram}
                onChange={(e) => setForm({ ...form, ram: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">—</option>
                {PHONE_RAM_OPTIONS.filter((v) => v !== 'Other').map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('storage')}</label>
              <select
                value={form.storage}
                onChange={(e) => setForm({ ...form, storage: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">—</option>
                {PHONE_STORAGE_OPTIONS.filter((v) => v !== 'Other').map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('color')}</label>
              <select
                value={form.color}
                onChange={(e) => setForm({ ...form, color: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
              >
                <option value="">—</option>
                {PHONE_COLOR_OPTIONS.filter((v) => v !== 'Other').map((v) => (
                  <option key={v} value={v}>{v}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {t('batteryHealth')} (%) <span className="text-slate-400">({t('optional')})</span>
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={form.battery_health}
                onChange={(e) => setForm({ ...form, battery_health: e.target.value })}
                placeholder="0 – 100"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('imei')} *</label>
              <input
                required
                value={form.imei}
                onChange={(e) => setForm({ ...form, imei: e.target.value })}
                placeholder="IMEI / SN"
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('purchasePrice')}</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={form.purchase_price}
                onChange={(e) => setForm({ ...form, purchase_price: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('sellingPrice')}</label>
              <input
                type="number"
                min={0}
                step="0.01"
                value={form.selling_price}
                onChange={(e) => setForm({ ...form, selling_price: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">{t('warrantyMonths')}</label>
              <input
                type="number"
                min={0}
                value={form.warranty_months}
                onChange={(e) => setForm({ ...form, warranty_months: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono-num"
              />
            </div>
            {editing && (
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">{t('status')}</label>
                <select
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(['in_stock', 'sold', 'reserved', 'returned', 'defective', 'supplier_returned'] as const).map((st) => (
                    <option key={st} value={st}>{t(`st_${st}`)}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
            <button type="button" onClick={() => setFormOpen(false)} className="px-4 py-2 bg-slate-100 rounded-lg font-medium">
              {t('cancel')}
            </button>
            <button type="submit" className="px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-medium">
              {t('save')}
            </button>
          </div>
        </form>
      </Modal>

      {/* Phone Detail Modal: Specs + Multi-Photo Manager + Purchase/Sales History */}
      <Modal
        open={Boolean(detail) || detailLoading}
        onClose={() => setDetail(null)}
        title={detail ? `${detail.brand || ''} ${detail.model || detail.product_name} — ${detail.imei}` : t('loading')}
        size="xl"
      >
        {detailLoading && !detail ? (
          <div className="p-8 text-center text-sm text-slate-500">{t('loading')}</div>
        ) : detail ? (
          <div className="space-y-5 text-sm">
            {/* Top summary */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-xs">
              <div>
                <div className="text-slate-500">{t('brand')} / {t('model')}</div>
                <div className="font-semibold text-slate-900 flex items-center gap-1.5 mt-0.5">
                  {detail.brand && <BrandLogo brand={detail.brand} size="xs" />}
                  <span>{detail.brand} {detail.model || detail.product_name}</span>
                </div>
              </div>
              <div>
                <div className="text-slate-500">{t('specs')}</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {[detail.ram, detail.storage, detail.color].filter(Boolean).join(' / ') || '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">{t('batteryHealth')}</div>
                <div className="font-semibold font-mono-num text-slate-900 mt-0.5">
                  {detail.battery_health !== null && detail.battery_health !== undefined ? `${detail.battery_health}%` : '—'}
                </div>
              </div>
              <div>
                <div className="text-slate-500">{t('status')}</div>
                <div className="mt-0.5">
                  <span className={`inline-block px-2 py-0.5 rounded text-xs font-medium ${statusTone(detail.status, detail.archived)}`}>
                    {detail.archived ? t('archived') : t(`st_${detail.status}`)}
                  </span>
                </div>
              </div>
              <div>
                <div className="text-slate-500">{t('imei')}</div>
                <div className="font-mono-num font-semibold text-slate-900 mt-0.5">{detail.imei}</div>
              </div>
              <div>
                <div className="text-slate-500">{t('purchasePrice')}</div>
                <div className="font-mono-num font-semibold text-slate-900 mt-0.5">
                  {formatMoney(detail.purchase_price, settings.currency, lang)}
                </div>
              </div>
              <div>
                <div className="text-slate-500">{t('sellingPrice')}</div>
                <div className="font-mono-num font-bold text-blue-700 mt-0.5">
                  {formatMoney(detail.selling_price, settings.currency, lang)}
                </div>
              </div>
            </div>

            {/* Per-device Multi-Photo Manager */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold text-slate-800">
                  <Camera className="w-4 h-4 text-blue-600" />
                  <span>{t('photos')} ({(detail.photos || []).length})</span>
                </div>
                {can('inventory.manage') && (
                  <div>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      className="hidden"
                      onChange={handlePhotoUpload}
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-700 hover:bg-blue-800 text-white text-xs font-medium rounded-lg"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>{t('uploadPhotos')}</span>
                    </button>
                  </div>
                )}
              </div>

              {(detail.photos || []).length === 0 ? (
                <div className="border border-dashed border-slate-300 rounded-xl p-6 text-center text-xs text-slate-400">
                  {t('noPhotos')}
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {(detail.photos as PhonePhoto[]).map((ph) => (
                    <div
                      key={ph.id}
                      className={`border rounded-xl overflow-hidden bg-white ${
                        ph.is_main ? 'border-blue-500 ring-2 ring-blue-100' : 'border-slate-200'
                      }`}
                    >
                      <div className="relative aspect-square bg-slate-100 group">
                        <img
                          src={ph.url}
                          alt="Phone"
                          className="w-full h-full object-cover cursor-pointer"
                          onClick={() => setLightboxUrl(ph.url)}
                        />
                        {ph.is_main ? (
                          <span className="absolute top-1.5 start-1.5 px-2 py-0.5 bg-blue-700 text-white text-[10px] font-semibold rounded">
                            {t('mainPhoto')}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setLightboxUrl(ph.url)}
                          className="absolute top-1.5 end-1.5 p-1 bg-slate-900/60 text-white rounded opacity-0 group-hover:opacity-100 transition-opacity"
                        >
                          <Maximize2 className="w-3 h-3" />
                        </button>
                      </div>
                      {can('inventory.manage') && (
                        <div className="flex items-center justify-between px-2 py-1.5 text-[11px] bg-slate-50">
                          {ph.is_main ? (
                            <span className="text-blue-700 font-medium inline-flex items-center gap-1">
                              <Star className="w-3 h-3 fill-blue-600" /> Main
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleSetMainPhoto(ph.id)}
                              className="text-slate-600 hover:text-blue-700 font-medium inline-flex items-center gap-1"
                            >
                              <Star className="w-3 h-3" /> {t('setMainPhoto')}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeletePhoto(ph.id)}
                            title={t('removePhoto')}
                            className="text-red-500 hover:text-red-700 p-0.5"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Purchase & Sales History */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
              <div>
                <h4 className="font-semibold text-xs text-slate-700 mb-2">{t('purchaseHistory')}</h4>
                {(detail.purchaseHistory || []).length === 0 ? (
                  <div className="text-xs text-slate-400 bg-slate-50 rounded-lg p-3">{t('noData')}</div>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                    {detail.purchaseHistory.map((ph: any) => (
                      <div key={ph.id} className="p-2.5 flex justify-between gap-2">
                        <div>
                          <div className="font-mono-num font-semibold text-slate-800">{ph.invoice_no}</div>
                          <div className="text-slate-500">{ph.supplier_name || '—'} · {ph.purchase_date || formatDateTime(ph.created_at, lang).date}</div>
                        </div>
                        <div className="font-mono-num font-semibold">{formatMoney(ph.unit_cost, settings.currency, lang)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <h4 className="font-semibold text-xs text-slate-700 mb-2">{t('salesHistory')}</h4>
                {(detail.saleHistory || []).length === 0 ? (
                  <div className="text-xs text-slate-400 bg-slate-50 rounded-lg p-3">{t('noData')}</div>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                    {detail.saleHistory.map((sh: any) => (
                      <div key={sh.id} className="p-2.5 flex justify-between gap-2">
                        <div>
                          <div className="font-mono-num font-semibold text-slate-800">{sh.invoice_no}</div>
                          <div className="text-slate-500">{sh.customer_name || t('walkIn')} · {formatDateTime(sh.created_at, lang).date}</div>
                        </div>
                        <div className="font-mono-num font-semibold text-emerald-700">{formatMoney(sh.total, settings.currency, lang)}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
              {can('inventory.manage') && (
                <button
                  type="button"
                  onClick={() => openEdit(detail)}
                  className="px-3.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <Edit className="w-3.5 h-3.5" /> {t('edit')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setDetail(null)}
                className="px-4 py-1.5 bg-blue-700 text-white rounded-lg text-xs font-medium"
              >
                {t('close')}
              </button>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Photo Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[95] bg-slate-950/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            className="absolute top-4 end-4 p-2 rounded-full bg-white/10 text-white hover:bg-white/20"
            onClick={() => setLightboxUrl(null)}
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="Preview"
            className="max-w-full max-h-[88vh] object-contain rounded-lg"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
