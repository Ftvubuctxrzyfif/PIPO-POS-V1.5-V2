import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { type AuthedRequest, hasPerm, logActivity, requireAuth, requirePerm } from '../auth.ts';
import { getDb, paths, withTransaction } from '../db.ts';
import { generateBarcode, generateSku, isBarcodeTaken, round2, saveBase64Image } from '../helpers.ts';
import { computeFifoConsumption } from '../fifo.ts';

export const catalogRouter = Router();

// Categories
catalogRouter.get('/categories', requireAuth, (req, res) => {
  const db = getDb();
  const type = String(req.query.type || '');
  const baseSelect = `
    SELECT c.*,
      CASE c.type
        WHEN 'product' THEN (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.product_type != 'accessory')
        WHEN 'accessory' THEN (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.product_type = 'accessory')
        WHEN 'spare_part' THEN (SELECT COUNT(*) FROM spare_parts sp WHERE sp.category_id = c.id)
        WHEN 'expense' THEN (SELECT COUNT(*) FROM expenses e WHERE e.category = c.name)
        ELSE 0
      END AS item_count
    FROM categories c
  `;
  const rows = type
    ? db.prepare(`${baseSelect} WHERE c.type = ? ORDER BY c.name ASC`).all(type)
    : db.prepare(`${baseSelect} ORDER BY c.type ASC, c.name ASC`).all();
  res.json(rows);
});

function canManageCategoryType(user: AuthedRequest['user'], type: string): boolean {
  if (!user) return false;
  if (user.role === 'admin' || user.role === 'manager') return true;
  if (type === 'product' || type === 'accessory') return hasPerm(user, 'inventory.manage');
  if (type === 'spare_part') return hasPerm(user, 'spare_parts.manage');
  if (type === 'expense') return hasPerm(user, 'expenses.manage');
  return false;
}

catalogRouter.post('/categories', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const name = String(req.body?.name || '').trim();
  const type = String(req.body?.type || 'product');
  if (!name || !['product', 'accessory', 'spare_part', 'expense'].includes(type)) {
    res.status(400).json({ error: 'Valid category name and type are required.' });
    return;
  }
  if (!canManageCategoryType(req.user, type)) {
    res.status(403).json({ error: 'Permission denied for this category type.' });
    return;
  }
  const dup = db
    .prepare('SELECT 1 FROM categories WHERE name = ? COLLATE NOCASE AND type = ?')
    .get(name, type);
  if (dup) {
    res.status(409).json({ error: 'Category already exists.' });
    return;
  }
  try {
    const info = db
      .prepare('INSERT INTO categories (name, type, created_at) VALUES (?, ?, ?)')
      .run(name, type, new Date().toISOString());
    const id = Number(info.lastInsertRowid);
    logActivity(req.user, 'categories.create', 'category', id, `${name} (${type})`);
    res.status(201).json({ id, name, type, item_count: 0 });
  } catch {
    res.status(409).json({ error: 'Category already exists.' });
  }
});

catalogRouter.put('/categories/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as
    | { id: number; name: string; type: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  if (!canManageCategoryType(req.user, existing.type)) {
    res.status(403).json({ error: 'Permission denied for this category type.' });
    return;
  }
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Category name is required.' });
    return;
  }
  const dup = db
    .prepare('SELECT 1 FROM categories WHERE name = ? COLLATE NOCASE AND type = ? AND id != ?')
    .get(name, existing.type, id);
  if (dup) {
    res.status(409).json({ error: 'Category already exists.' });
    return;
  }
  withTransaction((tx) => {
    tx.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, id);
    if (existing.type === 'expense' && existing.name !== name) {
      tx.prepare('UPDATE expenses SET category = ? WHERE category = ?').run(name, existing.name);
    }
  });
  logActivity(req.user, 'categories.update', 'category', id, `${existing.name} -> ${name}`);
  res.json(db.prepare('SELECT * FROM categories WHERE id = ?').get(id));
});

catalogRouter.delete('/categories/:id', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as
    | { id: number; name: string; type: string }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Category not found.' });
    return;
  }
  if (!canManageCategoryType(req.user, existing.type)) {
    res.status(403).json({ error: 'Permission denied for this category type.' });
    return;
  }
  db.prepare('DELETE FROM categories WHERE id = ?').run(id);
  logActivity(req.user, 'categories.delete', 'category', id, `${existing.name} (${existing.type})`);
  res.json({ ok: true });
});

// Brands
catalogRouter.get('/brands', requireAuth, (_req, res) => {
  res.json(getDb().prepare('SELECT * FROM brands ORDER BY name ASC').all());
});

catalogRouter.post('/brands', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Brand name is required.' });
    return;
  }
  const dup = getDb()
    .prepare('SELECT 1 FROM brands WHERE name = ? COLLATE NOCASE')
    .get(name);
  if (dup) {
    res.status(409).json({ error: 'Brand already exists.' });
    return;
  }
  try {
    const info = getDb()
      .prepare('INSERT INTO brands (name, created_at) VALUES (?, ?)')
      .run(name, new Date().toISOString());
    res.status(201).json({ id: Number(info.lastInsertRowid), name });
  } catch {
    res.status(409).json({ error: 'Brand already exists.' });
  }
});

catalogRouter.delete('/brands/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const info = getDb().prepare('DELETE FROM brands WHERE id = ?').run(Number(req.params.id));
  if (info.changes === 0) {
    res.status(404).json({ error: 'Brand not found.' });
    return;
  }
  res.json({ ok: true });
});

// Barcode & SKU generator
catalogRouter.post('/barcode/generate', requireAuth, (req, res) => {
  const format = String(req.body?.format || 'EAN13').toUpperCase();
  const prefix = String(req.body?.prefix || 'PRD').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'PRD';
  res.json({
    barcode: generateBarcode(format),
    sku: generateSku(prefix),
    format,
  });
});

// Unified barcode / IMEI / SKU lookup across the entire system
catalogRouter.get('/barcode/lookup', requireAuth, (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) {
    res.status(400).json({ error: 'Barcode or IMEI is required.' });
    return;
  }
  const db = getDb();

  // 1. Check phone IMEI
  const device = db
    .prepare(
      `SELECT d.*, p.name AS product_name, p.sku, p.barcode, p.brand, p.model, p.selling_price AS product_selling_price, p.purchase_price AS product_purchase_price, p.product_type
       FROM phone_devices d
       JOIN products p ON p.id = d.product_id
       WHERE d.imei = ? COLLATE NOCASE OR (d.imei2 != '' AND d.imei2 = ? COLLATE NOCASE) OR (d.serial_number != '' AND d.serial_number = ? COLLATE NOCASE)`
    )
    .get(code, code, code);
  if (device) {
    res.json({ matchType: 'phone_device', item: device });
    return;
  }

  // 2. Check products barcode/SKU (internal SKU fallback preserved)
  const product = db
    .prepare(
      `SELECT p.*, c.name AS category_name, s.name AS supplier_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.barcode = ? COLLATE NOCASE OR p.sku = ? COLLATE NOCASE`
    )
    .get(code, code);
  if (product) {
    res.json({ matchType: 'product', item: product });
    return;
  }

  // 3. Check spare parts barcode/SKU
  const part = db
    .prepare(
      `SELECT sp.*, c.name AS category_name, s.name AS supplier_name
       FROM spare_parts sp
       LEFT JOIN categories c ON c.id = sp.category_id
       LEFT JOIN suppliers s ON s.id = sp.supplier_id
       WHERE sp.barcode = ? COLLATE NOCASE OR sp.sku = ? COLLATE NOCASE`
    )
    .get(code, code);
  if (part) {
    res.json({ matchType: 'spare_part', item: part });
    return;
  }

  res.status(404).json({ error: 'No product, accessory, IMEI, or spare part found for this barcode.' });
});

// Global search across phones/IMEIs, accessories, and spare parts (legacy general rows hidden from normal UI)
catalogRouter.get('/search', requireAuth, (req: AuthedRequest, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  if (!q) {
    res.json({ phones: [], products: [], accessories: [], spare_parts: [], devices: [] });
    return;
  }
  const like = `%${q}%`;
  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager';

  const phoneRows = db
    .prepare(
      `SELECT p.*, c.name AS category_name
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.status = 'active' AND p.product_type = 'phone'
         AND (p.name LIKE ? OR p.brand LIKE ? OR p.model LIKE ? OR p.barcode LIKE ?
              OR p.ram LIKE ? OR p.storage LIKE ? OR p.color LIKE ? OR c.name LIKE ?
              OR EXISTS (SELECT 1 FROM phone_devices d WHERE d.product_id = p.id AND d.imei LIKE ?))
       ORDER BY p.updated_at DESC LIMIT 20`
    )
    .all(like, like, like, like, like, like, like, like, like) as Array<Record<string, unknown>>;

  const accRows = db
    .prepare(
      `SELECT p.id, p.name, p.barcode, p.barcode_format, p.category_id, c.name AS category_name,
              p.purchase_price, p.selling_price, p.quantity, p.product_type
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.status = 'active' AND p.product_type = 'accessory'
         AND (p.name LIKE ? OR p.barcode LIKE ? OR c.name LIKE ?)
       ORDER BY p.updated_at DESC LIMIT 20`
    )
    .all(like, like, like) as Array<Record<string, unknown>>;

  const partRows = db
    .prepare(
      `SELECT sp.*, c.name AS category_name
       FROM spare_parts sp
       LEFT JOIN categories c ON c.id = sp.category_id
       WHERE COALESCE(sp.status, 'active') = 'active'
         AND (sp.name LIKE ? OR sp.barcode LIKE ? OR sp.compatible_brand LIKE ? OR sp.compatible_model LIKE ? OR c.name LIKE ?)
       ORDER BY sp.updated_at DESC LIMIT 20`
    )
    .all(like, like, like, like, like) as Array<Record<string, unknown>>;

  const devRows = db
    .prepare(
      `SELECT d.id, d.product_id, d.imei, d.imei2, d.color, d.storage, d.ram, d.status, d.selling_price,
              p.name AS product_name, p.brand, p.model, p.barcode, c.name AS category_name
       FROM phone_devices d
       JOIN products p ON p.id = d.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE d.imei LIKE ? OR (d.imei2 != '' AND d.imei2 LIKE ?) OR (d.serial_number != '' AND d.serial_number LIKE ?)
       ORDER BY d.id DESC LIMIT 15`
    )
    .all(like, like, like);

  const safePhones = canSeeCost ? phoneRows : phoneRows.map((r) => ({ ...r, purchase_price: 0 }));
  res.json({
    phones: safePhones,
    products: safePhones,
    accessories: canSeeCost ? accRows : accRows.map((r) => ({ ...r, purchase_price: 0 })),
    spare_parts: canSeeCost || req.user?.role === 'technician' ? partRows : partRows.map((r) => ({ ...r, purchase_price: 0 })),
    devices: devRows,
  });
});

// Products CRUD (includes phones, general items, and accessories)
catalogRouter.get('/products', requireAuth, requirePerm('inventory.view'), (req: AuthedRequest, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
  const brand = String(req.query.brand || '').trim();
  const type = String(req.query.product_type || '').trim();
  const excludeType = String(req.query.exclude_type || '').trim();
  const stockFilter = String(req.query.stock_filter || '').trim();
  const activeOnly = req.query.active_only === '1';
  const includeArchived = req.query.include_archived === '1';
  const statusFilter = String(req.query.status || '').trim();

  const where: string[] = [];
  const params: Array<string | number> = [];

  if (q) {
    where.push(
      `(p.name LIKE ? OR p.barcode LIKE ? OR p.brand LIKE ? OR p.model LIKE ? OR p.ram LIKE ? OR p.storage LIKE ? OR p.color LIKE ? OR c.name LIKE ?
        OR EXISTS (SELECT 1 FROM phone_devices d WHERE d.product_id = p.id AND (d.imei LIKE ? OR (d.imei2 != '' AND d.imei2 LIKE ?))))`
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like, like, like, like, like);
  }
  if (categoryId) {
    where.push('p.category_id = ?');
    params.push(categoryId);
  }
  if (brand) {
    where.push('p.brand = ? COLLATE NOCASE');
    params.push(brand);
  }
  if (type && ['phone', 'accessory', 'general'].includes(type)) {
    where.push('p.product_type = ?');
    params.push(type);
  }
  if (excludeType && ['phone', 'accessory', 'general'].includes(excludeType)) {
    where.push('p.product_type != ?');
    params.push(excludeType);
  }
  if (statusFilter === 'inactive' || statusFilter === 'archived') {
    where.push("p.status = 'inactive'");
  } else if (activeOnly || (!includeArchived && statusFilter !== 'all')) {
    where.push("p.status = 'active'");
  }
  if (stockFilter === 'low') {
    where.push('p.quantity > 0 AND p.quantity <= p.min_stock');
  } else if (stockFilter === 'out') {
    where.push('p.quantity <= 0');
  }

  const sql = `
    SELECT p.*, c.name AS category_name, s.name AS supplier_name,
      (SELECT COUNT(*) FROM phone_devices d WHERE d.product_id = p.id AND d.status = 'in_stock' AND COALESCE(d.archived, 0) = 0) AS available_imeis,
      (SELECT COUNT(*) FROM stock_batches sb WHERE sb.item_type = 'product' AND sb.item_id = p.id AND sb.remaining_qty > 0) AS batch_count,
      (SELECT MIN(sb.unit_cost) FROM stock_batches sb WHERE sb.item_type = 'product' AND sb.item_id = p.id AND sb.remaining_qty > 0) AS batch_min_cost,
      (SELECT MAX(sb.unit_cost) FROM stock_batches sb WHERE sb.item_type = 'product' AND sb.item_id = p.id AND sb.remaining_qty > 0) AS batch_max_cost,
      (SELECT ROUND(SUM(sb.remaining_qty * sb.unit_cost) / NULLIF(SUM(sb.remaining_qty), 0), 2)
       FROM stock_batches sb WHERE sb.item_type = 'product' AND sb.item_id = p.id AND sb.remaining_qty > 0) AS batch_avg_cost
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN suppliers s ON s.id = p.supplier_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY p.updated_at DESC, p.id DESC
    LIMIT 500
  `;
  const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager';
  res.json(
    canSeeCost
      ? rows
      : rows.map((r) => ({ ...r, purchase_price: 0, batch_min_cost: 0, batch_max_cost: 0, batch_avg_cost: 0 }))
  );
});

// Get FIFO stock batches for any product or spare part
catalogRouter.get('/stock-batches', requireAuth, (req: AuthedRequest, res) => {
  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager';
  if (!canSeeCost) {
    res.status(403).json({ error: 'Permission denied.' });
    return;
  }
  const itemType = req.query.item_type === 'spare_part' ? 'spare_part' : 'product';
  const itemId = Number(req.query.item_id);
  if (!itemId) {
    res.status(400).json({ error: 'item_id is required.' });
    return;
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM stock_batches WHERE item_type = ? AND item_id = ? AND remaining_qty > 0 ORDER BY created_at ASC, id ASC`
    )
    .all(itemType, itemId);
  res.json(rows);
});

catalogRouter.post('/products', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Product name is required.' });
    return;
  }

  const barcodeFormat = ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || '').toUpperCase())
    ? String(b.barcode_format).toUpperCase()
    : 'CODE128';
  const productType = ['phone', 'accessory', 'general'].includes(b.product_type) ? b.product_type : 'general';
  // Keep internal sku column silently populated for DB backward compatibility
  const sku = String(b.sku || '').trim() || generateSku(productType === 'phone' ? 'PHN' : productType === 'accessory' ? 'ACC' : 'PRD');
  let barcode = String(b.barcode || '').trim();
  const autoGenerated = !barcode;

  const db = getDb();
  if (autoGenerated) {
    try {
      barcode = generateBarcode(barcodeFormat);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Could not generate unique barcode.' });
      return;
    }
  } else if (isBarcodeTaken(barcode)) {
    res.status(409).json({ error: 'Barcode already assigned to another item.' });
    return;
  }

  let imageUrl = '';
  if (b.image_url) {
    try {
      imageUrl = saveBase64Image(String(b.image_url), 'prd');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image' });
      return;
    }
  }

  const now = new Date().toISOString();
  const initQty = Math.max(0, round2(b.quantity || 0));
  const purchasePrice = Math.max(0, round2(b.purchase_price || 0));
  const sellingPrice = Math.max(0, round2(b.selling_price || 0));
  // Context-aware brand & phone specs rules (V1.2 Sec 3):
  // - Phones: brand REQUIRED, RAM/Storage/Color enabled
  // - Products (general): NO brand/model/phone-spec fields
  // - Accessories: NO brand/model/phone-spec fields (strictly 6 fields)
  const brand = productType === 'phone' ? String(b.brand || '').trim() : '';
  const model = productType === 'phone' ? String(b.model || '').trim() : '';
  if (productType === 'phone' && !brand) {
    res.status(400).json({ error: 'Phone brand is required.' });
    return;
  }
  const ram = productType === 'phone' ? String(b.ram || '').trim() : '';
  const storage = productType === 'phone' ? String(b.storage || '').trim() : '';
  const color = productType === 'phone' ? String(b.color || '').trim() : '';

  try {
    const created = withTransaction((tx) => {
      const info = tx
        .prepare(
          `INSERT INTO products
           (sku, barcode, barcode_format, name, category_id, brand, model, ram, storage, color, description, product_type,
            purchase_price, selling_price, quantity, min_stock, max_stock, supplier_id, image_url,
            status, shelf_location, warranty_months, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          sku,
          barcode,
          barcodeFormat,
          name,
          b.category_id ? Number(b.category_id) : null,
          brand,
          model,
          ram,
          storage,
          color,
          productType === 'accessory' ? '' : String(b.description || '').trim(),
          productType,
          purchasePrice,
          sellingPrice,
          initQty,
          productType === 'accessory' ? 0 : round2(b.min_stock || 0),
          productType === 'accessory' ? 0 : round2(b.max_stock || 0),
          productType === 'accessory' ? null : (b.supplier_id ? Number(b.supplier_id) : null),
          imageUrl,
          b.status === 'inactive' ? 'inactive' : 'active',
          productType === 'accessory' ? '' : String(b.shelf_location || '').trim(),
          productType === 'accessory' ? 0 : Math.max(0, Number(b.warranty_months) || 0),
          now,
          now
        );

      const id = Number(info.lastInsertRowid);
      if (initQty > 0) {
        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('product', ?, ?, 'opening_stock', ?, 0, ?, 'Initial stock', 'product', ?, ?, ?, ?)`
        ).run(id, name, initQty, initQty, id, req.user?.id ?? null, req.user?.full_name || '', now);
        tx.prepare(
          `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, unit_cost, received_qty, remaining_qty, created_at)
           VALUES ('product', ?, 'opening_stock', ?, ?, ?, ?, ?)`
        ).run(id, id, purchasePrice, initQty, initQty, now);
      }
      return id;
    });

    logActivity(req.user, 'products.create', 'product', created, `Created ${name} (${productType})`);
    res.status(201).json(db.prepare('SELECT * FROM products WHERE id = ?').get(created));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create item.';
    if (/UNIQUE|Duplicate barcode/i.test(msg)) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

catalogRouter.put('/products/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }

  const b = req.body || {};
  const name = String(b.name ?? existing.name).trim();
  // Never wipe internal SKU or auto-regenerate barcode on edit
  const sku = String(b.sku || existing.sku).trim() || String(existing.sku);
  const barcode = String(b.barcode ?? existing.barcode).trim();
  if (!name) {
    res.status(400).json({ error: 'Product name is required.' });
    return;
  }
  if (!barcode) {
    res.status(400).json({ error: 'Barcode cannot be empty.' });
    return;
  }

  if (barcode.toLowerCase() !== String(existing.barcode).toLowerCase() && isBarcodeTaken(barcode, 'products', id)) {
    res.status(409).json({ error: 'Barcode already assigned to another item.' });
    return;
  }

  const canEditCost = hasPerm(req.user, 'inventory.edit_cost') || req.user?.role === 'admin' || req.user?.role === 'manager';
  const newPurchasePrice = canEditCost
    ? Math.max(0, round2(b.purchase_price ?? existing.purchase_price))
    : Number(existing.purchase_price);
  const newSellingPrice = Math.max(0, round2(b.selling_price ?? existing.selling_price));
  const oldPurchasePrice = Number(existing.purchase_price) || 0;
  const oldSellingPrice = Number(existing.selling_price) || 0;

  let imageUrl = String(existing.image_url || '');
  if (b.image_url !== undefined) {
    try {
      imageUrl = b.image_url ? saveBase64Image(String(b.image_url), 'prd') : '';
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid image' });
      return;
    }
  }

  const productType = ['phone', 'accessory', 'general'].includes(String(b.product_type ?? existing.product_type))
    ? String(b.product_type ?? existing.product_type)
    : 'general';
  const brand = productType === 'phone' ? String(b.brand ?? existing.brand ?? '').trim() : '';
  const model = productType === 'phone' ? String(b.model ?? existing.model ?? '').trim() : '';
  if (productType === 'phone' && !brand) {
    res.status(400).json({ error: 'Phone brand is required.' });
    return;
  }
  const ram = productType === 'phone' ? String(b.ram ?? existing.ram ?? '').trim() : '';
  const storage = productType === 'phone' ? String(b.storage ?? existing.storage ?? '').trim() : '';
  const color = productType === 'phone' ? String(b.color ?? existing.color ?? '').trim() : '';

  try {
    db.prepare(
      `UPDATE products SET
        sku = ?, barcode = ?, barcode_format = ?, name = ?, category_id = ?, brand = ?, model = ?,
        ram = ?, storage = ?, color = ?,
        description = ?, product_type = ?, purchase_price = ?, selling_price = ?, min_stock = ?,
        max_stock = ?, supplier_id = ?, image_url = ?, status = ?, shelf_location = ?,
        warranty_months = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      sku,
      barcode,
      ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || existing.barcode_format).toUpperCase())
        ? String(b.barcode_format || existing.barcode_format).toUpperCase()
        : 'CODE128',
      name,
      b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : (existing.category_id as number | null),
      brand,
      model,
      ram,
      storage,
      color,
      productType === 'accessory' ? '' : String(b.description ?? existing.description).trim(),
      productType,
      newPurchasePrice,
      newSellingPrice,
      round2(b.min_stock ?? existing.min_stock),
      round2(b.max_stock ?? existing.max_stock),
      b.supplier_id !== undefined ? (b.supplier_id ? Number(b.supplier_id) : null) : (existing.supplier_id as number | null),
      imageUrl,
      b.status === 'inactive' ? 'inactive' : 'active',
      String(b.shelf_location ?? existing.shelf_location).trim(),
      Math.max(0, Number(b.warranty_months ?? existing.warranty_months) || 0),
      new Date().toISOString(),
      id
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Update failed';
    if (/UNIQUE|Duplicate barcode/i.test(msg)) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
    res.status(400).json({ error: msg });
    return;
  }

  const priceChanges: string[] = [];
  if (newPurchasePrice !== oldPurchasePrice) {
    priceChanges.push(`purchase: ${oldPurchasePrice} -> ${newPurchasePrice}`);
  }
  if (newSellingPrice !== oldSellingPrice) {
    priceChanges.push(`selling: ${oldSellingPrice} -> ${newSellingPrice}`);
  }
  if (priceChanges.length > 0) {
    logActivity(req.user, 'products.price_change', 'product', id, `${name}: ${priceChanges.join(', ')}`);
  } else {
    logActivity(req.user, 'products.update', 'product', id, `Updated ${name}`);
  }
  res.json(db.prepare('SELECT * FROM products WHERE id = ?').get(id));
});

// Direct price update endpoint (never alters historical invoices or stock_batches costs!)
catalogRouter.post('/products/:id/price', requireAuth, (req: AuthedRequest, res) => {
  if (!hasPerm(req.user, 'inventory.edit_cost') && !hasPerm(req.user, 'inventory.manage') && req.user?.role !== 'admin' && req.user?.role !== 'manager') {
    res.status(403).json({ error: 'Permission denied.' });
    return;
  }
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, name, purchase_price, selling_price FROM products WHERE id = ?').get(id) as
    | { id: number; name: string; purchase_price: number; selling_price: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Product not found.' });
    return;
  }
  const canEditCost = hasPerm(req.user, 'inventory.edit_cost') || req.user?.role === 'admin' || req.user?.role === 'manager';
  const newPurchase = req.body?.purchase_price !== undefined && canEditCost
    ? Math.max(0, round2(req.body.purchase_price))
    : existing.purchase_price;
  const newSelling = req.body?.selling_price !== undefined
    ? Math.max(0, round2(req.body.selling_price))
    : existing.selling_price;

  db.prepare('UPDATE products SET purchase_price = ?, selling_price = ?, updated_at = ? WHERE id = ?').run(
    newPurchase,
    newSelling,
    new Date().toISOString(),
    id
  );
  const changes: string[] = [];
  if (newPurchase !== existing.purchase_price) changes.push(`purchase: ${existing.purchase_price} -> ${newPurchase}`);
  if (newSelling !== existing.selling_price) changes.push(`selling: ${existing.selling_price} -> ${newSelling}`);
  if (changes.length > 0) {
    logActivity(req.user, 'products.price_change', 'product', id, `${existing.name}: ${changes.join(', ')}`);
  }
  res.json(db.prepare('SELECT * FROM products WHERE id = ?').get(id));
});

catalogRouter.delete('/products/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const prod = db.prepare('SELECT id, quantity, name FROM products WHERE id = ?').get(id) as
    | { id: number; quantity: number; name: string }
    | undefined;
  if (!prod) {
    res.status(404).json({ error: 'Item not found.' });
    return;
  }
  const hasHistory =
    Number(prod.quantity) > 0 ||
    Boolean(db.prepare('SELECT 1 FROM sale_items WHERE product_id = ?').get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM purchase_items WHERE item_type = 'product' AND item_id = ?").get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM stock_batches WHERE item_type = 'product' AND item_id = ?").get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM inventory_movements WHERE item_type = 'product' AND item_id = ?").get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM opening_stock_entries WHERE item_type = 'product' AND item_id = ?").get(id)) ||
    Boolean(db.prepare('SELECT 1 FROM phone_devices WHERE product_id = ?').get(id));

  if (hasHistory) {
    db.prepare("UPDATE products SET status = 'inactive', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      id
    );
    logActivity(req.user, 'products.archive', 'product', id, prod.name);
    res.json({ ok: true, deactivated: true, archived: true });
    return;
  }
  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  logActivity(req.user, 'products.delete', 'product', id, prod.name);
  res.json({ ok: true, deleted: true });
});

catalogRouter.post('/products/:id/restore', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const prod = db.prepare('SELECT id, name FROM products WHERE id = ?').get(id) as
    | { id: number; name: string }
    | undefined;
  if (!prod) {
    res.status(404).json({ error: 'Item not found.' });
    return;
  }
  db.prepare("UPDATE products SET status = 'active', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  logActivity(req.user, 'products.restore', 'product', id, prod.name);
  res.json({ ok: true, restored: true });
});

// Stock Adjustment / Stocktaking / Damaged / Lost (for products)
catalogRouter.post(
  '/products/:id/adjust',
  requireAuth,
  requirePerm('inventory.adjust_stock'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const movementType = String(req.body?.movement_type || 'adjustment_in');
    const qty = round2(Math.abs(Number(req.body?.quantity) || 0));
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      res.status(400).json({ error: 'Reason is required for every stock adjustment.' });
      return;
    }

    try {
      const updated = withTransaction((tx) => {
        const p = tx.prepare('SELECT * FROM products WHERE id = ?').get(id) as
          | { id: number; name: string; quantity: number; purchase_price: number }
          | undefined;
        if (!p) throw new Error('Product not found.');

        let newQty = p.quantity;
        let delta = 0;
        if (movementType === 'stocktake') {
          newQty = Math.max(0, round2(Number(req.body?.new_quantity ?? p.quantity)));
          delta = round2(newQty - p.quantity);
        } else if (['adjustment_in', 'return_good'].includes(movementType)) {
          delta = qty;
          newQty = round2(p.quantity + qty);
        } else {
          delta = -qty;
          newQty = round2(p.quantity - qty);
          if (newQty < 0) throw new Error('Resulting stock cannot be negative.');
        }

        const now = new Date().toISOString();
        tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(newQty, now, id);

        if (delta > 0) {
          tx.prepare(
            `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
             VALUES ('product', ?, ?, ?, ?, ?, ?, ?)`
          ).run(id, movementType === 'return_good' ? 'return' : 'adjustment', id, delta, delta, round2(req.body?.unit_cost ?? p.purchase_price), now);
        } else if (delta < 0) {
          const batches = tx
            .prepare(
              `SELECT id, remaining_qty, unit_cost FROM stock_batches
               WHERE item_type = 'product' AND item_id = ? AND remaining_qty > 0
               ORDER BY created_at ASC, id ASC`
            )
            .all(id) as Array<{ id: number; remaining_qty: number; unit_cost: number }>;
          const fifo = computeFifoConsumption(batches, Math.abs(delta), p.purchase_price);
          for (const slice of fifo.slices) {
            tx.prepare('UPDATE stock_batches SET remaining_qty = ROUND(remaining_qty - ?, 2) WHERE id = ?').run(
              slice.qty,
              slice.batch_id
            );
          }
        }

        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('product', ?, ?, ?, ?, ?, ?, ?, 'adjustment', ?, ?, ?, ?)`
        ).run(id, p.name, movementType, delta, p.quantity, newQty, reason, id, req.user?.id ?? null, req.user?.full_name || '', now);

        return tx.prepare('SELECT * FROM products WHERE id = ?').get(id);
      });

      logActivity(req.user, 'products.adjust', 'product', id, `${movementType}: ${reason}`);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Adjustment failed' });
    }
  }
);

// Phone Devices / IMEI tracking (with per-device battery_health, photos, archive, edit, delete)
function normalizeBatteryHealth(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new Error('Battery Health must be a number between 0 and 100.');
  }
  return Math.round(n);
}

function attachDevicePhotos<T extends { id: number }>(db: ReturnType<typeof getDb>, rows: T[]) {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const photos = db
    .prepare(
      `SELECT id, device_id, filename, is_main, created_at
       FROM phone_photos
       WHERE device_id IN (${placeholders})
       ORDER BY is_main DESC, id ASC`
    )
    .all(...ids) as Array<{ id: number; device_id: number; filename: string; is_main: number; created_at: string }>;
  const map = new Map<number, typeof photos>();
  for (const p of photos) {
    const arr = map.get(p.device_id) || [];
    arr.push(p);
    map.set(p.device_id, arr);
  }
  return rows.map((r) => {
    const list = (map.get(r.id) || []).map((p) => ({
      ...p,
      url: `/api/uploads/${p.filename}`,
    }));
    const main = list.find((p) => p.is_main) || list[0] || null;
    return {
      ...r,
      photos: list,
      main_photo_url: main ? main.url : '',
    };
  });
}

catalogRouter.get('/devices', requireAuth, requirePerm('inventory.view'), (req: AuthedRequest, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const status = String(req.query.status || '').trim();
  const brand = String(req.query.brand || '').trim();
  const storage = String(req.query.storage || '').trim();
  const ram = String(req.query.ram || '').trim();
  const color = String(req.query.color || '').trim();
  const includeArchived = req.query.include_archived === '1';
  const archivedOnly = req.query.archived === '1';
  const productId = req.query.product_id ? Number(req.query.product_id) : null;
  const sort = String(req.query.sort || 'newest').trim();

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (q) {
    where.push(
      "(d.imei LIKE ? OR (d.imei2 != '' AND d.imei2 LIKE ?) OR d.serial_number LIKE ? OR d.color LIKE ? OR d.ram LIKE ? OR d.storage LIKE ? OR p.name LIKE ? OR p.brand LIKE ? OR p.model LIKE ? OR p.barcode LIKE ?)"
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like, like, like, like, like);
  }
  if (status) {
    where.push('d.status = ?');
    params.push(status);
  }
  if (brand) {
    where.push('p.brand = ? COLLATE NOCASE');
    params.push(brand);
  }
  if (storage) {
    where.push('d.storage = ? COLLATE NOCASE');
    params.push(storage);
  }
  if (ram) {
    where.push('d.ram = ? COLLATE NOCASE');
    params.push(ram);
  }
  if (color) {
    where.push('d.color LIKE ?');
    params.push(`%${color}%`);
  }
  if (archivedOnly) {
    where.push('COALESCE(d.archived, 0) = 1');
  } else if (!includeArchived) {
    where.push('COALESCE(d.archived, 0) = 0');
  }
  if (productId) {
    where.push('d.product_id = ?');
    params.push(productId);
  }

  const orderBy =
    sort === 'price_asc'
      ? 'd.selling_price ASC, d.id DESC'
      : sort === 'price_desc'
        ? 'd.selling_price DESC, d.id DESC'
        : sort === 'model'
          ? 'p.brand ASC, p.model ASC, d.id DESC'
          : sort === 'battery'
            ? 'COALESCE(d.battery_health, -1) DESC, d.id DESC'
            : 'd.id DESC';

  const rows = db
    .prepare(
      `SELECT d.*, p.name AS product_name, p.barcode, p.brand, p.model, p.product_type, p.status AS product_status,
              c.name AS category_name,
              cu.name AS customer_name, s.name AS supplier_name,
              pu.invoice_no AS purchase_invoice_no,
              sa.invoice_no AS sale_invoice_no
       FROM phone_devices d
       JOIN products p ON p.id = d.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN customers cu ON cu.id = d.customer_id
       LEFT JOIN suppliers s ON s.id = d.supplier_id
       LEFT JOIN purchases pu ON pu.id = d.purchase_id
       LEFT JOIN sales sa ON sa.id = d.sale_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY ${orderBy}
       LIMIT 500`
    )
    .all(...params) as Array<{ id: number; purchase_price: number } & Record<string, unknown>>;

  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager';
  const withPhotos = attachDevicePhotos(db, rows);
  res.json(canSeeCost ? withPhotos : withPhotos.map((r) => ({ ...r, purchase_price: 0 })));
});

catalogRouter.get('/devices/:id', requireAuth, requirePerm('inventory.view'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const row = db
    .prepare(
      `SELECT d.*, p.name AS product_name, p.barcode, p.brand, p.model, p.product_type, p.status AS product_status,
              c.name AS category_name,
              cu.name AS customer_name, cu.phone AS customer_phone,
              s.name AS supplier_name,
              pu.invoice_no AS purchase_invoice_no, pu.purchase_date AS purchase_invoice_date,
              sa.invoice_no AS sale_invoice_no, sa.created_at AS sale_invoice_date
       FROM phone_devices d
       JOIN products p ON p.id = d.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN customers cu ON cu.id = d.customer_id
       LEFT JOIN suppliers s ON s.id = d.supplier_id
       LEFT JOIN purchases pu ON pu.id = d.purchase_id
       LEFT JOIN sales sa ON sa.id = d.sale_id
       WHERE d.id = ?`
    )
    .get(id) as ({ id: number; purchase_price: number; imei: string } & Record<string, unknown>) | undefined;
  if (!row) {
    res.status(404).json({ error: 'Phone device not found.' });
    return;
  }
  const [device] = attachDevicePhotos(db, [row]);
  const purchaseHistory = db
    .prepare(
      `SELECT p.id, p.invoice_no, p.purchase_date, p.supplier_name, pi.unit_cost, pi.quantity, pi.total
       FROM purchase_items pi
       JOIN purchases p ON p.id = pi.purchase_id
       WHERE p.id = ? AND pi.item_type = 'product' AND pi.item_id = ?
       ORDER BY p.id DESC`
    )
    .all(Number(row.purchase_id || 0), Number(row.product_id || 0));
  const saleHistory = db
    .prepare(
      `SELECT s.id, s.invoice_no, s.created_at, s.customer_name, s.status, si.unit_price, si.discount, si.total, si.imei, si.battery_health
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE si.device_id = ? OR (si.imei != '' AND si.imei = ?)
       ORDER BY s.id DESC`
    )
    .all(id, row.imei);
  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager';
  res.json({
    device: canSeeCost ? device : { ...device, purchase_price: 0 },
    purchaseHistory: canSeeCost ? purchaseHistory : [],
    saleHistory,
  });
});

catalogRouter.post('/devices', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const productId = Number(b.product_id);
  const imei = String(b.imei || '').trim();
  if (!productId || !imei) {
    res.status(400).json({ error: 'Product and IMEI / SN are required.' });
    return;
  }
  let batteryHealth: number | null = null;
  try {
    batteryHealth = normalizeBatteryHealth(b.battery_health);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid battery health' });
    return;
  }

  try {
    const created = withTransaction((tx) => {
      const product = tx.prepare('SELECT * FROM products WHERE id = ?').get(productId) as
        | {
            id: number;
            name: string;
            quantity: number;
            purchase_price: number;
            selling_price: number;
            warranty_months: number;
            color: string;
            storage: string;
            ram: string;
          }
        | undefined;
      if (!product) throw new Error('Product not found.');

      const dup = tx
        .prepare("SELECT 1 FROM phone_devices WHERE imei = ? COLLATE NOCASE")
        .get(imei);
      if (dup) throw new Error('Duplicate IMEI / SN: this device is already registered.');

      const now = new Date().toISOString();
      const devicePurchasePrice =
        b.purchase_price !== undefined && b.purchase_price !== '' ? round2(b.purchase_price) : round2(product.purchase_price);
      const info = tx
        .prepare(
          `INSERT INTO phone_devices
           (product_id, imei, imei2, serial_number, color, storage, ram, battery_health, purchase_price, selling_price,
            supplier_id, warranty_months, purchase_date, status, notes, archived, created_at, updated_at)
           VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, 0, ?, ?)`
        )
        .run(
          productId,
          imei,
          String(b.serial_number || '').trim(),
          String(b.color || product.color || '').trim(),
          String(b.storage || product.storage || '').trim(),
          String(b.ram || product.ram || '').trim(),
          batteryHealth,
          devicePurchasePrice,
          b.selling_price !== undefined && b.selling_price !== '' ? round2(b.selling_price) : round2(product.selling_price),
          b.supplier_id ? Number(b.supplier_id) : null,
          b.warranty_months !== undefined && b.warranty_months !== '' ? Math.max(0, Number(b.warranty_months) || 0) : (Number(product.warranty_months) || 0),
          String(b.purchase_date || now.slice(0, 10)),
          String(b.notes || '').trim(),
          now,
          now
        );
      const deviceId = Number(info.lastInsertRowid);

      const newQty = round2(product.quantity + 1);
      tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(newQty, now, productId);
      tx.prepare(
        `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
         VALUES ('product', ?, 'adjustment', ?, 1, 1, ?, ?)`
      ).run(productId, deviceId, devicePurchasePrice, now);
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('product', ?, ?, 'adjustment_in', 1, ?, ?, ?, 'device', ?, ?, ?, ?)`
      ).run(
        productId,
        product.name,
        product.quantity,
        newQty,
        `Added phone IMEI: ${imei}`,
        deviceId,
        req.user?.id ?? null,
        req.user?.full_name || '',
        now
      );

      return tx.prepare('SELECT * FROM phone_devices WHERE id = ?').get(deviceId);
    });

    logActivity(req.user, 'devices.create', 'device', imei, `Registered IMEI ${imei}`);
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register IMEI' });
  }
});

catalogRouter.put('/devices/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM phone_devices WHERE id = ?').get(id) as
    | {
        id: number;
        product_id: number;
        imei: string;
        imei2: string;
        serial_number: string;
        color: string;
        storage: string;
        ram: string;
        battery_health: number | null;
        purchase_price: number;
        selling_price: number;
        warranty_months: number;
        status: string;
        notes: string;
        archived: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Phone device not found.' });
    return;
  }
  const b = req.body || {};
  const imei = String(b.imei ?? existing.imei).trim();
  if (!imei) {
    res.status(400).json({ error: 'IMEI / SN is required.' });
    return;
  }
  const dup = db
    .prepare("SELECT 1 FROM phone_devices WHERE id != ? AND imei = ? COLLATE NOCASE")
    .get(id, imei);
  if (dup) {
    res.status(409).json({ error: 'Duplicate IMEI / SN: another device already uses this value.' });
    return;
  }
  let batteryHealth: number | null = existing.battery_health;
  if (Object.prototype.hasOwnProperty.call(b, 'battery_health')) {
    try {
      batteryHealth = normalizeBatteryHealth(b.battery_health);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid battery health' });
      return;
    }
  }
  const canEditCost = hasPerm(req.user, 'inventory.edit_cost') || req.user?.role === 'admin' || req.user?.role === 'manager';
  const purchasePrice = canEditCost ? round2(b.purchase_price ?? existing.purchase_price) : existing.purchase_price;
  const sellingPrice = round2(b.selling_price ?? existing.selling_price);
  const warrantyMonths = Math.max(0, Number(b.warranty_months ?? existing.warranty_months) || 0);
  const validStatuses = ['in_stock', 'sold', 'returned', 'damaged', 'warranty'];
  const status = validStatuses.includes(String(b.status ?? existing.status)) ? String(b.status ?? existing.status) : existing.status;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE phone_devices
     SET imei = ?, serial_number = ?, color = ?, storage = ?, ram = ?, battery_health = ?,
         purchase_price = ?, selling_price = ?, warranty_months = ?, status = ?, notes = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    imei,
    String(b.serial_number ?? existing.serial_number ?? '').trim(),
    String(b.color ?? existing.color ?? '').trim(),
    String(b.storage ?? existing.storage ?? '').trim(),
    String(b.ram ?? existing.ram ?? '').trim(),
    batteryHealth,
    purchasePrice,
    sellingPrice,
    warrantyMonths,
    status,
    String(b.notes ?? existing.notes ?? '').trim(),
    now,
    id
  );
  logActivity(req.user, 'devices.update', 'device', imei, `Updated phone IMEI ${imei}`);
  const row = db.prepare('SELECT * FROM phone_devices WHERE id = ?').get(id) as { id: number };
  res.json(attachDevicePhotos(db, [row])[0]);
});

catalogRouter.delete('/devices/:id', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const device = db.prepare('SELECT * FROM phone_devices WHERE id = ?').get(id) as
    | {
        id: number;
        product_id: number;
        imei: string;
        status: string;
        sale_id: number | null;
        purchase_id: number | null;
      }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'Phone device not found.' });
    return;
  }
  const hasHistory =
    device.status !== 'in_stock' ||
    Boolean(device.sale_id) ||
    Boolean(device.purchase_id) ||
    Boolean(db.prepare('SELECT 1 FROM sale_items WHERE device_id = ?').get(id)) ||
    Boolean(db.prepare('SELECT 1 FROM warranties WHERE imei = ? COLLATE NOCASE').get(device.imei)) ||
    Boolean(db.prepare('SELECT 1 FROM repairs WHERE imei = ? COLLATE NOCASE').get(device.imei)) ||
    Boolean(db.prepare('SELECT 1 FROM phone_photos WHERE device_id = ?').get(id));

  if (hasHistory) {
    db.prepare('UPDATE phone_devices SET archived = 1, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
    logActivity(req.user, 'devices.archive', 'device', device.imei, `Archived phone IMEI ${device.imei}`);
    res.json({ ok: true, archived: true, deactivated: true });
    return;
  }

  withTransaction((tx) => {
    tx.prepare('DELETE FROM phone_devices WHERE id = ?').run(id);
    const prod = tx.prepare('SELECT id, quantity FROM products WHERE id = ?').get(device.product_id) as
      | { id: number; quantity: number }
      | undefined;
    if (prod && prod.quantity > 0) {
      const remaining = (
        tx.prepare("SELECT COUNT(*) AS c FROM phone_devices WHERE product_id = ? AND status = 'in_stock' AND COALESCE(archived,0) = 0").get(prod.id) as { c: number }
      ).c;
      if (remaining < prod.quantity) {
        tx.prepare('UPDATE products SET quantity = ?, updated_at = ? WHERE id = ?').run(remaining, new Date().toISOString(), prod.id);
      }
    }
  });
  logActivity(req.user, 'devices.delete', 'device', device.imei, `Deleted unused phone IMEI ${device.imei}`);
  res.json({ ok: true, deleted: true });
});

catalogRouter.post('/devices/:id/restore', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const device = db.prepare('SELECT id, imei FROM phone_devices WHERE id = ?').get(id) as
    | { id: number; imei: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'Phone device not found.' });
    return;
  }
  db.prepare('UPDATE phone_devices SET archived = 0, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  logActivity(req.user, 'devices.restore', 'device', device.imei, `Restored phone IMEI ${device.imei}`);
  res.json({ ok: true, restored: true });
});

catalogRouter.post('/devices/:id/photos', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const deviceId = Number(req.params.id);
  const device = db.prepare('SELECT id, imei FROM phone_devices WHERE id = ?').get(deviceId) as
    | { id: number; imei: string }
    | undefined;
  if (!device) {
    res.status(404).json({ error: 'Phone device not found.' });
    return;
  }
  const dataUrl = String(req.body?.data_url || '');
  if (!dataUrl) {
    res.status(400).json({ error: 'Image data is required.' });
    return;
  }
  try {
    const url = saveBase64Image(dataUrl, `phone${deviceId}`);
    const filename = path.basename(url);
    const existingCount = (
      db.prepare('SELECT COUNT(*) AS c FROM phone_photos WHERE device_id = ?').get(deviceId) as { c: number }
    ).c;
    const isMain = existingCount === 0 || req.body?.is_main ? 1 : 0;
    const now = new Date().toISOString();
    const photo = withTransaction((tx) => {
      if (isMain) {
        tx.prepare('UPDATE phone_photos SET is_main = 0 WHERE device_id = ?').run(deviceId);
      }
      const info = tx
        .prepare('INSERT INTO phone_photos (device_id, filename, is_main, created_at) VALUES (?, ?, ?, ?)')
        .run(deviceId, filename, isMain, now);
      return tx
        .prepare('SELECT id, device_id, filename, is_main, created_at FROM phone_photos WHERE id = ?')
        .get(Number(info.lastInsertRowid)) as {
          id: number;
          device_id: number;
          filename: string;
          is_main: number;
          created_at: string;
        };
    });
    logActivity(req.user, 'devices.photo_add', 'device', device.imei, `Added photo #${photo.id}`);
    res.status(201).json({ ...photo, url: `/api/uploads/${photo.filename}` });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload photo' });
  }
});

catalogRouter.put('/devices/:id/photos/:photoId/main', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const deviceId = Number(req.params.id);
  const photoId = Number(req.params.photoId);
  const photo = db.prepare('SELECT id FROM phone_photos WHERE id = ? AND device_id = ?').get(photoId, deviceId);
  if (!photo) {
    res.status(404).json({ error: 'Photo not found for this phone.' });
    return;
  }
  withTransaction((tx) => {
    tx.prepare('UPDATE phone_photos SET is_main = 0 WHERE device_id = ?').run(deviceId);
    tx.prepare('UPDATE phone_photos SET is_main = 1 WHERE id = ? AND device_id = ?').run(photoId, deviceId);
  });
  res.json({ ok: true });
});

catalogRouter.delete('/devices/:id/photos/:photoId', requireAuth, requirePerm('inventory.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const deviceId = Number(req.params.id);
  const photoId = Number(req.params.photoId);
  const photo = db
    .prepare('SELECT id, filename, is_main FROM phone_photos WHERE id = ? AND device_id = ?')
    .get(photoId, deviceId) as { id: number; filename: string; is_main: number } | undefined;
  if (!photo) {
    res.status(404).json({ error: 'Photo not found for this phone.' });
    return;
  }
  withTransaction((tx) => {
    tx.prepare('DELETE FROM phone_photos WHERE id = ? AND device_id = ?').run(photoId, deviceId);
    if (photo.is_main) {
      const next = tx
        .prepare('SELECT id FROM phone_photos WHERE device_id = ? ORDER BY id ASC LIMIT 1')
        .get(deviceId) as { id: number } | undefined;
      if (next) {
        tx.prepare('UPDATE phone_photos SET is_main = 1 WHERE id = ?').run(next.id);
      }
    }
  });
  const stillUsed = db.prepare('SELECT 1 FROM phone_photos WHERE filename = ?').get(photo.filename);
  if (!stillUsed) {
    const filePath = path.resolve(paths.uploadsDir, path.basename(photo.filename));
    if (filePath.startsWith(path.resolve(paths.uploadsDir) + path.sep) && fs.existsSync(filePath)) {
      try {
        fs.unlinkSync(filePath);
      } catch {
        // ignore fs cleanup error
      }
    }
  }
  res.json({ ok: true });
});

// ==================== OPENING STOCK (NO PURCHASE, NO DEBT, NO CASH MOVEMENT) ====================
catalogRouter.post('/opening-stock', requireAuth, (req: AuthedRequest, res) => {
  const canDo =
    hasPerm(req.user, 'inventory.manage') ||
    hasPerm(req.user, 'inventory.adjust_stock') ||
    hasPerm(req.user, 'spare_parts.manage') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager';
  if (!canDo) {
    res.status(403).json({ error: 'Permission denied for opening stock.' });
    return;
  }

  const b = req.body || {};
  const itemType: 'product' | 'spare_part' = b.item_type === 'spare_part' ? 'spare_part' : 'product';
  const idempotencyKey = String(b.idempotency_key || '').trim() || null;
  const qty = Math.max(0, round2(Number(b.quantity) || 0));
  const unitCost = Math.max(0, round2(Number(b.purchase_price ?? b.unit_cost) || 0));
  const sellingPrice = b.selling_price !== undefined && b.selling_price !== '' ? Math.max(0, round2(b.selling_price)) : null;
  const notes = String(b.notes || 'Opening stock').trim();
  const mode = b.mode === 'existing' || (!b.mode && b.item_id) ? 'existing' : 'new';
  const imeis: string[] = Array.isArray(b.imei_list)
    ? b.imei_list.map((s: unknown) => String(s).trim()).filter(Boolean)
    : [];

  if (qty <= 0 && mode === 'existing') {
    res.status(400).json({ error: 'Opening stock quantity must be greater than zero.' });
    return;
  }

  try {
    const result = withTransaction((tx) => {
      if (idempotencyKey) {
        const dup = tx.prepare('SELECT id FROM opening_stock_entries WHERE idempotency_key = ?').get(idempotencyKey);
        if (dup) throw new Error('DUPLICATE_OPENING_STOCK');
      }

      const now = new Date().toISOString();
      let itemId: number;
      let itemName: string;
      let prevQty = 0;
      let newQty = qty;
      let batchId: number | null = null;

      if (mode === 'existing') {
        itemId = Number(b.item_id);
        if (!itemId) throw new Error('Select an existing item.');

        if (itemType === 'product') {
          const p = tx.prepare('SELECT * FROM products WHERE id = ?').get(itemId) as
            | {
                id: number;
                name: string;
                quantity: number;
                purchase_price: number;
                selling_price: number;
                product_type: string;
                color: string;
                storage: string;
                ram: string;
                warranty_months: number;
              }
            | undefined;
          if (!p) throw new Error('Product not found.');
          if (imeis.length > 0) {
            if (p.product_type !== 'phone') throw new Error('IMEIs can only be added to phones.');
            if (new Set(imeis.map((v) => v.toLowerCase())).size !== imeis.length) {
              throw new Error('Duplicate IMEI in list.');
            }
            if (imeis.length !== qty) {
              throw new Error(`IMEI count (${imeis.length}) must match quantity (${qty}).`);
            }
          }
          itemName = p.name;
          prevQty = p.quantity;
          newQty = round2(p.quantity + qty);
          const effectiveCost = b.purchase_price !== undefined && b.purchase_price !== '' ? unitCost : round2(p.purchase_price);
          const effectiveSell = sellingPrice !== null ? sellingPrice : round2(p.selling_price);
          tx.prepare('UPDATE products SET quantity = ?, selling_price = ?, updated_at = ? WHERE id = ?').run(
            newQty,
            effectiveSell,
            now,
            itemId
          );
          if (effectiveSell !== p.selling_price) {
            logActivity(req.user, 'products.price_change', 'product', itemId, `${itemName}: selling: ${p.selling_price} -> ${effectiveSell}`);
          }
          const bInfo = tx
            .prepare(
              `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
               VALUES ('product', ?, 'opening_stock', ?, ?, ?, ?, ?)`
            )
            .run(itemId, null, qty, qty, effectiveCost, now);
          batchId = Number(bInfo.lastInsertRowid);
          for (const raw of imeis) {
            const entry = String(raw || '').trim();
            if (!entry) continue;
            const dupImei = tx
              .prepare("SELECT 1 FROM phone_devices WHERE imei = ? COLLATE NOCASE")
              .get(entry);
            if (dupImei) throw new Error(`Duplicate IMEI / SN: ${entry}`);
            tx.prepare(
              `INSERT INTO phone_devices
               (product_id, imei, imei2, color, storage, ram, purchase_price, selling_price, warranty_months, purchase_date, status, notes, created_at)
               VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, ?)`
            ).run(itemId, entry, p.color, p.storage, p.ram, effectiveCost, effectiveSell, p.warranty_months, now.slice(0, 10), 'Opening stock', now);
          }
        } else {
          const sp = tx.prepare('SELECT * FROM spare_parts WHERE id = ?').get(itemId) as
            | { id: number; name: string; available_qty: number; purchase_price: number; selling_price: number }
            | undefined;
          if (!sp) throw new Error('Spare part not found.');
          itemName = sp.name;
          prevQty = sp.available_qty;
          newQty = round2(sp.available_qty + qty);
          const effectiveCost = b.purchase_price !== undefined && b.purchase_price !== '' ? unitCost : round2(sp.purchase_price);
          const effectiveSell = sellingPrice !== null ? sellingPrice : round2(sp.selling_price);
          tx.prepare('UPDATE spare_parts SET available_qty = ?, selling_price = ?, updated_at = ? WHERE id = ?').run(
            newQty,
            effectiveSell,
            now,
            itemId
          );
          if (effectiveSell !== sp.selling_price) {
            logActivity(req.user, 'spare_parts.price_change', 'spare_part', itemId, `${itemName}: selling: ${sp.selling_price} -> ${effectiveSell}`);
          }
          const bInfo = tx
            .prepare(
              `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
               VALUES ('spare_part', ?, 'opening_stock', ?, ?, ?, ?, ?)`
            )
            .run(itemId, null, qty, qty, effectiveCost, now);
          batchId = Number(bInfo.lastInsertRowid);
        }
      } else {
        // Create new item directly via Opening Stock
        const name = String(b.name || '').trim();
        if (!name) throw new Error('Item name is required.');
        const barcodeFormat = ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || '').toUpperCase())
          ? String(b.barcode_format).toUpperCase()
          : 'CODE128';
        const requestedBarcode = String(b.barcode || '').trim();
        if (requestedBarcode && isBarcodeTaken(requestedBarcode)) {
          throw new Error('BARCODE_DUPLICATE');
        }
        const barcode = requestedBarcode || generateBarcode(barcodeFormat);
        const sku = generateSku(itemType === 'spare_part' ? 'PRT' : 'PRD');
        itemName = name;

        if (itemType === 'product') {
          const validTypes = ['phone', 'accessory', 'general', 'charger', 'cable', 'battery', 'screen', 'other'];
          const productType =
            b.item_type === 'accessory'
              ? 'accessory'
              : validTypes.includes(b.product_type)
                ? String(b.product_type)
                : 'phone';
          const isPhone = productType === 'phone';
          const isAccessory = productType === 'accessory';
          const brand = isPhone ? String(b.brand || '').trim() : '';
          const model = isPhone ? String(b.model || '').trim() : '';
          if (isPhone && !brand) {
            throw new Error('Phone brand is required.');
          }
          if (imeis.length > 0) {
            if (!isPhone) throw new Error('IMEI / SN can only be added to phones.');
            const flatImeis = imeis.map((raw) => String(raw || '').trim().toLowerCase()).filter(Boolean);
            if (new Set(flatImeis).size !== flatImeis.length) {
              throw new Error('Duplicate IMEI / SN in list.');
            }
            if (imeis.length !== qty) {
              throw new Error(`IMEI / SN count (${imeis.length}) must match quantity (${qty}).`);
            }
          }
          const ram = isPhone ? String(b.ram || '').trim() : '';
          const storage = isPhone ? String(b.storage || '').trim() : '';
          const color = isPhone ? String(b.color || '').trim() : '';
          const info = tx
            .prepare(
              `INSERT INTO products
               (sku, barcode, barcode_format, name, category_id, brand, model, ram, storage, color, description,
                product_type, purchase_price, selling_price, quantity, min_stock, max_stock,
                supplier_id, image_url, status, shelf_location, warranty_months, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, 0, 0, NULL, '', 'active', '', ?, ?, ?)`
            )
            .run(
              sku,
              barcode,
              barcodeFormat,
              name,
              b.category_id ? Number(b.category_id) : null,
              brand,
              model,
              ram,
              storage,
              color,
              productType,
              unitCost,
              sellingPrice ?? 0,
              qty,
              isAccessory ? 0 : Math.max(0, Number(b.warranty_months) || 0),
              now,
              now
            );
          itemId = Number(info.lastInsertRowid);
          if (qty > 0) {
            const bInfo = tx
              .prepare(
                `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
                 VALUES ('product', ?, 'opening_stock', ?, ?, ?, ?, ?)`
              )
              .run(itemId, null, qty, qty, unitCost, now);
            batchId = Number(bInfo.lastInsertRowid);
          }
          for (const raw of imeis) {
            const entry = String(raw || '').trim();
            if (!entry) continue;
            const dupImei = tx
              .prepare("SELECT 1 FROM phone_devices WHERE imei = ? COLLATE NOCASE")
              .get(entry);
            if (dupImei) throw new Error(`Duplicate IMEI / SN: ${entry}`);
            tx.prepare(
              `INSERT INTO phone_devices
               (product_id, imei, imei2, color, storage, ram, purchase_price, selling_price, warranty_months, purchase_date, status, notes, created_at)
               VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, 'in_stock', ?, ?)`
            ).run(
              itemId,
              entry,
              color,
              storage,
              ram,
              unitCost,
              sellingPrice ?? 0,
              Math.max(0, Number(b.warranty_months) || 0),
              now.slice(0, 10),
              'Opening stock',
              now
            );
          }
        } else {
          const info = tx
            .prepare(
              `INSERT INTO spare_parts
               (sku, barcode, barcode_format, name, category_id, compatible_brand, compatible_model, quality,
                color, purchase_price, selling_price, available_qty, reserved_qty, damaged_qty, min_stock,
                supplier_id, shelf_location, notes, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 0, 0, 0, NULL, '', ?, ?, ?)`
            )
            .run(
              sku,
              barcode,
              barcodeFormat,
              name,
              b.category_id ? Number(b.category_id) : null,
              String(b.brand || b.compatible_brand || '').trim(),
              String(b.model || b.compatible_model || '').trim(),
              ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(b.quality) ? b.quality : 'original',
              unitCost,
              sellingPrice ?? 0,
              qty,
              notes,
              now,
              now
            );
          itemId = Number(info.lastInsertRowid);
          if (qty > 0) {
            const bInfo = tx
              .prepare(
                `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
                 VALUES ('spare_part', ?, 'opening_stock', ?, ?, ?, ?, ?)`
              )
              .run(itemId, null, qty, qty, unitCost, now);
            batchId = Number(bInfo.lastInsertRowid);
          }
        }
      }

      const entryInfo = tx
        .prepare(
          `INSERT INTO opening_stock_entries
           (idempotency_key, item_type, item_id, quantity, unit_cost, user_id, user_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          idempotencyKey,
          itemType,
          itemId,
          qty,
          unitCost,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );
      const entryId = Number(entryInfo.lastInsertRowid);
      if (batchId) {
        tx.prepare('UPDATE stock_batches SET source_id = ? WHERE id = ?').run(entryId, batchId);
      }

      if (qty > 0) {
        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES (?, ?, ?, 'opening_stock', ?, ?, ?, ?, 'opening_stock', ?, ?, ?, ?)`
        ).run(
          itemType,
          itemId,
          itemName,
          qty,
          prevQty,
          newQty,
          notes || 'Opening stock entry',
          entryId,
          req.user?.id ?? null,
          req.user?.full_name || '',
          now
        );
      }

      const table = itemType === 'spare_part' ? 'spare_parts' : 'products';
      return {
        entry: tx.prepare('SELECT * FROM opening_stock_entries WHERE id = ?').get(entryId),
        item: tx.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(itemId),
      };
    });

    logActivity(
      req.user,
      'opening_stock.create',
      itemType,
      (result.item as { id: number }).id,
      `+${qty} ${(result.item as { name: string }).name}`
    );
    res.status(201).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Opening stock failed';
    if (msg === 'BARCODE_DUPLICATE' || /UNIQUE|Duplicate barcode/i.test(msg)) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
    if (msg === 'DUPLICATE_OPENING_STOCK') {
      res.status(409).json({ error: 'This opening stock entry was already recorded.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

// Spare Parts CRUD
catalogRouter.get('/spare-parts', requireAuth, requirePerm('spare_parts.view'), (req: AuthedRequest, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const quality = String(req.query.quality || '').trim();
  const categoryId = req.query.category_id ? Number(req.query.category_id) : null;
  const brand = String(req.query.brand || '').trim();
  const stockFilter = String(req.query.stock_filter || '').trim();
  const includeArchived = req.query.include_archived === '1' || req.query.include_archived === 'true';
  const statusFilter = String(req.query.status || '').trim();

  const where: string[] = [];
  const params: Array<string | number> = [];
  if (statusFilter === 'inactive' || statusFilter === 'archived') {
    where.push("COALESCE(sp.status, 'active') = 'inactive'");
  } else if (statusFilter === 'active') {
    where.push("COALESCE(sp.status, 'active') = 'active'");
  } else if (!includeArchived) {
    where.push("COALESCE(sp.status, 'active') = 'active'");
  }
  if (q) {
    where.push(
      '(sp.name LIKE ? OR sp.barcode LIKE ? OR sp.compatible_brand LIKE ? OR sp.compatible_model LIKE ? OR c.name LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like);
  }
  if (categoryId) {
    where.push('sp.category_id = ?');
    params.push(categoryId);
  }
  if (brand) {
    where.push('sp.compatible_brand = ? COLLATE NOCASE');
    params.push(brand);
  }
  if (quality && ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(quality)) {
    where.push('sp.quality = ?');
    params.push(quality);
  }
  if (stockFilter === 'low') {
    where.push('sp.available_qty > 0 AND sp.available_qty <= sp.min_stock');
  } else if (stockFilter === 'out') {
    where.push('sp.available_qty <= 0');
  }

  const rows = db
    .prepare(
      `SELECT sp.*, c.name AS category_name, s.name AS supplier_name,
              (SELECT COUNT(*) FROM stock_batches sb WHERE sb.item_type = 'spare_part' AND sb.item_id = sp.id AND sb.remaining_qty > 0) AS batch_count,
              (SELECT MIN(sb.unit_cost) FROM stock_batches sb WHERE sb.item_type = 'spare_part' AND sb.item_id = sp.id AND sb.remaining_qty > 0) AS batch_min_cost,
              (SELECT MAX(sb.unit_cost) FROM stock_batches sb WHERE sb.item_type = 'spare_part' AND sb.item_id = sp.id AND sb.remaining_qty > 0) AS batch_max_cost,
              (SELECT ROUND(SUM(sb.remaining_qty * sb.unit_cost) / NULLIF(SUM(sb.remaining_qty), 0), 2) FROM stock_batches sb WHERE sb.item_type = 'spare_part' AND sb.item_id = sp.id AND sb.remaining_qty > 0) AS batch_avg_cost
       FROM spare_parts sp
       LEFT JOIN categories c ON c.id = sp.category_id
       LEFT JOIN suppliers s ON s.id = sp.supplier_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY sp.updated_at DESC, sp.id DESC
       LIMIT 500`
    )
    .all(...params) as Array<Record<string, unknown>>;

  const canSeeCost =
    hasPerm(req.user, 'inventory.edit_cost') ||
    hasPerm(req.user, 'reports.profit') ||
    req.user?.role === 'admin' ||
    req.user?.role === 'manager' ||
    req.user?.role === 'technician';
  res.json(
    canSeeCost
      ? rows
      : rows.map((r) => ({ ...r, purchase_price: 0, batch_min_cost: null, batch_max_cost: null, batch_avg_cost: null }))
  );
});

catalogRouter.post('/spare-parts', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  if (!name) {
    res.status(400).json({ error: 'Part name is required.' });
    return;
  }

  const barcodeFormat = ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || '').toUpperCase())
    ? String(b.barcode_format).toUpperCase()
    : 'CODE128';
  const sku = String(b.sku || '').trim() || generateSku('PRT');
  const requestedBarcode = String(b.barcode || '').trim();
  if (requestedBarcode && isBarcodeTaken(requestedBarcode)) {
    res.status(409).json({ error: 'Barcode already assigned to another item.' });
    return;
  }
  const barcode = requestedBarcode || generateBarcode(barcodeFormat);

  const now = new Date().toISOString();
  const avail = Math.max(0, round2(b.available_qty || 0));
  const damaged = Math.max(0, round2(b.damaged_qty || 0));
  const purchasePrice = Math.max(0, round2(b.purchase_price || 0));

  try {
    const id = withTransaction((tx) => {
      const info = tx
        .prepare(
          `INSERT INTO spare_parts
           (sku, barcode, barcode_format, name, category_id, compatible_brand, compatible_model, quality,
            color, purchase_price, selling_price, available_qty, reserved_qty, damaged_qty, min_stock,
            supplier_id, shelf_location, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          sku,
          barcode,
          barcodeFormat,
          name,
          b.category_id ? Number(b.category_id) : null,
          String(b.compatible_brand || '').trim(),
          String(b.compatible_model || '').trim(),
          ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(b.quality) ? b.quality : 'original',
          String(b.color || '').trim(),
          purchasePrice,
          Math.max(0, round2(b.selling_price || 0)),
          avail,
          damaged,
          round2(b.min_stock || 0),
          b.supplier_id ? Number(b.supplier_id) : null,
          String(b.shelf_location || '').trim(),
          String(b.notes || '').trim(),
          now,
          now
        );
      const partId = Number(info.lastInsertRowid);
      if (avail > 0) {
        tx.prepare(
          `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
           VALUES ('spare_part', ?, 'opening_stock', ?, ?, ?, ?, ?)`
        ).run(partId, partId, avail, avail, purchasePrice, now);
        tx.prepare(
          `INSERT INTO inventory_movements
           (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
           VALUES ('spare_part', ?, ?, 'opening_stock', ?, 0, ?, 'Initial spare part stock', 'spare_part', ?, ?, ?, ?)`
        ).run(partId, name, avail, avail, partId, req.user?.id ?? null, req.user?.full_name || '', now);
      }
      return partId;
    });

    logActivity(req.user, 'spare_parts.create', 'spare_part', id, `Created ${name}`);
    res.status(201).json(getDb().prepare('SELECT * FROM spare_parts WHERE id = ?').get(id));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to create spare part';
    if (/UNIQUE|Duplicate barcode/i.test(msg)) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
    res.status(400).json({ error: msg });
  }
});

catalogRouter.put('/spare-parts/:id', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Spare part not found.' });
    return;
  }

  const b = req.body || {};
  const name = String(b.name ?? existing.name).trim();
  const sku = String(b.sku ?? existing.sku).trim() || String(existing.sku) || generateSku('PRT');
  const barcode = String(b.barcode ?? existing.barcode).trim();
  if (!name) {
    res.status(400).json({ error: 'Part name is required.' });
    return;
  }
  if (!barcode) {
    res.status(400).json({ error: 'Barcode cannot be empty.' });
    return;
  }

  if (barcode.toLowerCase() !== String(existing.barcode).toLowerCase()) {
    if (isBarcodeTaken(barcode, 'spare_parts', id)) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
  }

  const oldPurchasePrice = round2(Number(existing.purchase_price) || 0);
  const oldSellingPrice = round2(Number(existing.selling_price) || 0);
  const newPurchasePrice = Math.max(0, round2(b.purchase_price ?? existing.purchase_price));
  const newSellingPrice = Math.max(0, round2(b.selling_price ?? existing.selling_price));

  try {
    db.prepare(
      `UPDATE spare_parts SET
        sku = ?, barcode = ?, barcode_format = ?, name = ?, category_id = ?, compatible_brand = ?,
        compatible_model = ?, quality = ?, color = ?, purchase_price = ?, selling_price = ?,
        min_stock = ?, supplier_id = ?, shelf_location = ?, notes = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      sku,
      barcode,
      ['EAN13', 'EAN8', 'CODE128'].includes(String(b.barcode_format || existing.barcode_format).toUpperCase())
        ? String(b.barcode_format || existing.barcode_format).toUpperCase()
        : 'CODE128',
      name,
      b.category_id !== undefined ? (b.category_id ? Number(b.category_id) : null) : (existing.category_id as number | null),
      String(b.compatible_brand ?? existing.compatible_brand).trim(),
      String(b.compatible_model ?? existing.compatible_model).trim(),
      ['original', 'oem', 'compatible', 'refurbished', 'used'].includes(String(b.quality ?? existing.quality))
        ? String(b.quality ?? existing.quality)
        : 'original',
      String(b.color ?? existing.color).trim(),
      newPurchasePrice,
      newSellingPrice,
      round2(b.min_stock ?? existing.min_stock),
      b.supplier_id !== undefined ? (b.supplier_id ? Number(b.supplier_id) : null) : (existing.supplier_id as number | null),
      String(b.shelf_location ?? existing.shelf_location).trim(),
      String(b.notes ?? existing.notes).trim(),
      new Date().toISOString(),
      id
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Update failed';
    if (/UNIQUE|Duplicate barcode/i.test(msg)) {
      res.status(409).json({ error: 'Barcode already assigned to another item.' });
      return;
    }
    res.status(400).json({ error: msg });
    return;
  }

  const priceChanges: string[] = [];
  if (newPurchasePrice !== oldPurchasePrice) priceChanges.push(`purchase: ${oldPurchasePrice} -> ${newPurchasePrice}`);
  if (newSellingPrice !== oldSellingPrice) priceChanges.push(`selling: ${oldSellingPrice} -> ${newSellingPrice}`);
  if (priceChanges.length > 0) {
    logActivity(req.user, 'spare_parts.price_change', 'spare_part', id, `${name}: ${priceChanges.join(', ')}`);
  } else {
    logActivity(req.user, 'spare_parts.update', 'spare_part', id, `Updated ${name}`);
  }
  res.json(db.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id));
});

// Direct price update for spare parts (never alters historical invoices or stock_batches)
catalogRouter.post('/spare-parts/:id/price', requireAuth, (req: AuthedRequest, res) => {
  if (!hasPerm(req.user, 'spare_parts.manage') && !hasPerm(req.user, 'inventory.edit_cost') && req.user?.role !== 'admin' && req.user?.role !== 'manager') {
    res.status(403).json({ error: 'Permission denied.' });
    return;
  }
  const db = getDb();
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT id, name, purchase_price, selling_price FROM spare_parts WHERE id = ?').get(id) as
    | { id: number; name: string; purchase_price: number; selling_price: number }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Spare part not found.' });
    return;
  }
  const newPurchase = req.body?.purchase_price !== undefined ? Math.max(0, round2(req.body.purchase_price)) : existing.purchase_price;
  const newSelling = req.body?.selling_price !== undefined ? Math.max(0, round2(req.body.selling_price)) : existing.selling_price;
  db.prepare('UPDATE spare_parts SET purchase_price = ?, selling_price = ?, updated_at = ? WHERE id = ?').run(
    newPurchase,
    newSelling,
    new Date().toISOString(),
    id
  );
  const changes: string[] = [];
  if (newPurchase !== existing.purchase_price) changes.push(`purchase: ${existing.purchase_price} -> ${newPurchase}`);
  if (newSelling !== existing.selling_price) changes.push(`selling: ${existing.selling_price} -> ${newSelling}`);
  if (changes.length > 0) {
    logActivity(req.user, 'spare_parts.price_change', 'spare_part', id, `${existing.name}: ${changes.join(', ')}`);
  }
  res.json(db.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id));
});

catalogRouter.post('/spare-parts/:id/adjust', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const movementType = String(req.body?.movement_type || 'adjustment_in');
  const qty = round2(Math.abs(Number(req.body?.quantity) || 0));
  const reason = String(req.body?.reason || '').trim();
  if (!reason || qty <= 0) {
    res.status(400).json({ error: 'Positive quantity and reason are required.' });
    return;
  }

  try {
    const updated = withTransaction((tx) => {
      const sp = tx.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id) as
        | { id: number; name: string; available_qty: number; damaged_qty: number; purchase_price: number }
        | undefined;
      if (!sp) throw new Error('Spare part not found.');

      const now = new Date().toISOString();
      let newAvail = sp.available_qty;
      let newDamaged = sp.damaged_qty;
      let delta = 0;

      if (movementType === 'adjustment_in') {
        newAvail = round2(sp.available_qty + qty);
        delta = qty;
        tx.prepare(
          `INSERT INTO stock_batches (item_type, item_id, source_type, source_id, received_qty, remaining_qty, unit_cost, created_at)
           VALUES ('spare_part', ?, 'adjustment', ?, ?, ?, ?, ?)`
        ).run(id, id, qty, qty, round2(req.body?.unit_cost ?? sp.purchase_price), now);
      } else if (movementType === 'damaged') {
        if (sp.available_qty < qty) throw new Error('Not enough available stock.');
        newAvail = round2(sp.available_qty - qty);
        newDamaged = round2(sp.damaged_qty + qty);
        delta = -qty;
      } else if (movementType === 'lost' || movementType === 'adjustment_out') {
        if (sp.available_qty < qty) throw new Error('Not enough available stock.');
        newAvail = round2(sp.available_qty - qty);
        delta = -qty;
      } else {
        throw new Error('Invalid adjustment type.');
      }

      if (delta < 0) {
        const batches = tx
          .prepare(
            `SELECT id, remaining_qty, unit_cost FROM stock_batches
             WHERE item_type = 'spare_part' AND item_id = ? AND remaining_qty > 0
             ORDER BY created_at ASC, id ASC`
          )
          .all(id) as Array<{ id: number; remaining_qty: number; unit_cost: number }>;
        const fifo = computeFifoConsumption(batches, Math.abs(delta), sp.purchase_price);
        for (const slice of fifo.slices) {
          tx.prepare('UPDATE stock_batches SET remaining_qty = ROUND(remaining_qty - ?, 2) WHERE id = ?').run(
            slice.qty,
            slice.batch_id
          );
        }
      }

      tx.prepare(
        'UPDATE spare_parts SET available_qty = ?, damaged_qty = ?, updated_at = ? WHERE id = ?'
      ).run(newAvail, newDamaged, now, id);
      tx.prepare(
        `INSERT INTO inventory_movements
         (item_type, item_id, item_name, movement_type, quantity_change, previous_qty, new_qty, reason, reference_type, reference_id, user_id, user_name, created_at)
         VALUES ('spare_part', ?, ?, ?, ?, ?, ?, ?, 'spare_part_adjust', ?, ?, ?, ?)`
      ).run(id, sp.name, movementType, delta, sp.available_qty, newAvail, reason, id, req.user?.id ?? null, req.user?.full_name || '', now);

      return tx.prepare('SELECT * FROM spare_parts WHERE id = ?').get(id);
    });
    logActivity(req.user, 'spare_parts.adjust', 'spare_part', id, `${movementType}: ${reason}`);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Adjustment failed' });
  }
});

catalogRouter.delete('/spare-parts/:id', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const sp = db.prepare('SELECT id, name, available_qty, reserved_qty, damaged_qty FROM spare_parts WHERE id = ?').get(id) as
    | { id: number; name: string; available_qty: number; reserved_qty: number; damaged_qty: number }
    | undefined;
  if (!sp) {
    res.status(404).json({ error: 'Spare part not found.' });
    return;
  }
  const hasHistory =
    Number(sp.available_qty) > 0 ||
    Number(sp.reserved_qty) > 0 ||
    Number(sp.damaged_qty) > 0 ||
    Boolean(db.prepare('SELECT 1 FROM repair_parts WHERE spare_part_id = ?').get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM purchase_items WHERE item_type = 'spare_part' AND item_id = ?").get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM stock_batches WHERE item_type = 'spare_part' AND item_id = ?").get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM inventory_movements WHERE item_type = 'spare_part' AND item_id = ?").get(id)) ||
    Boolean(db.prepare("SELECT 1 FROM opening_stock_entries WHERE item_type = 'spare_part' AND item_id = ?").get(id));

  if (hasHistory) {
    db.prepare("UPDATE spare_parts SET status = 'inactive', updated_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      id
    );
    logActivity(req.user, 'spare_parts.archive', 'spare_part', id, sp.name);
    res.json({ ok: true, deactivated: true, archived: true });
    return;
  }
  db.prepare('DELETE FROM spare_parts WHERE id = ?').run(id);
  logActivity(req.user, 'spare_parts.delete', 'spare_part', id, sp.name);
  res.json({ ok: true, deleted: true });
});

catalogRouter.post('/spare-parts/:id/restore', requireAuth, requirePerm('spare_parts.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const sp = db.prepare('SELECT id, name FROM spare_parts WHERE id = ?').get(id) as
    | { id: number; name: string }
    | undefined;
  if (!sp) {
    res.status(404).json({ error: 'Spare part not found.' });
    return;
  }
  db.prepare("UPDATE spare_parts SET status = 'active', updated_at = ? WHERE id = ?").run(
    new Date().toISOString(),
    id
  );
  logActivity(req.user, 'spare_parts.restore', 'spare_part', id, sp.name);
  res.json({ ok: true, restored: true });
});

// Inventory Movements History
catalogRouter.get('/inventory/movements', requireAuth, (req, res) => {
  const db = getDb();
  const itemType = String(req.query.item_type || '');
  const itemId = req.query.item_id ? Number(req.query.item_id) : null;
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (itemType && ['product', 'spare_part'].includes(itemType)) {
    where.push('item_type = ?');
    params.push(itemType);
  }
  if (itemId) {
    where.push('item_id = ?');
    params.push(itemId);
  }
  const rows = db
    .prepare(
      `SELECT * FROM inventory_movements ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`
    )
    .all(...params);
  res.json(rows);
});
