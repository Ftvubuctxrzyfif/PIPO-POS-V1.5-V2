import { Router } from 'express';
import { type AuthedRequest, logActivity, requireAuth, requirePerm } from '../auth.ts';
import { getDb, withTransaction } from '../db.ts';
import { nextDocNo, recordCashMovement, round2, saveBase64Image } from '../helpers.ts';

export const financeReportsRouter = Router();

// ==================== WARRANTIES & CLAIMS ====================
financeReportsRouter.get('/warranties', requireAuth, requirePerm('warranties.view'), (req, res) => {
  const db = getDb();
  const q = String(req.query.q || '').trim();
  const statusFilter = String(req.query.status || '').trim();
  const today = new Date().toISOString().slice(0, 10);

  // Sync expired statuses accurately from end_date
  db.prepare(
    "UPDATE warranties SET status = 'expired' WHERE status = 'active' AND end_date < ?"
  ).run(today);

  const where: string[] = [];
  const params: Array<string> = [];
  if (q) {
    where.push(
      '(warranty_no LIKE ? OR source_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR item_name LIKE ? OR imei LIKE ?)'
    );
    const like = `%${q}%`;
    params.push(like, like, like, like, like, like);
  }
  if (statusFilter) {
    where.push('status = ?');
    params.push(statusFilter);
  }

  const rows = db
    .prepare(
      `SELECT * FROM warranties ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 300`
    )
    .all(...params) as Array<Record<string, unknown>>;

  res.json(
    rows.map((w) => ({
      ...w,
      claims: db
        .prepare('SELECT * FROM warranty_claims WHERE warranty_id = ? ORDER BY id DESC')
        .all(Number(w.id)),
    }))
  );
});

financeReportsRouter.post('/warranties/:id/claims', requireAuth, requirePerm('warranties.manage'), (req: AuthedRequest, res) => {
  const db = getDb();
  const warrantyId = Number(req.params.id);
  const issue = String(req.body?.issue_description || '').trim();
  if (!issue) {
    res.status(400).json({ error: 'Issue description is required.' });
    return;
  }
  const w = db.prepare('SELECT * FROM warranties WHERE id = ?').get(warrantyId);
  if (!w) {
    res.status(404).json({ error: 'Warranty not found.' });
    return;
  }
  const now = new Date().toISOString();
  const claimNo = nextDocNo('claim', 'CLM');
  const info = db
    .prepare(
      `INSERT INTO warranty_claims (warranty_id, claim_no, issue_description, resolution, status, user_id, user_name, created_at)
       VALUES (?, ?, ?, '', 'open', ?, ?, ?)`
    )
    .run(warrantyId, claimNo, issue, req.user?.id ?? null, req.user?.full_name || '', now);
  db.prepare("UPDATE warranties SET status = 'claimed' WHERE id = ?").run(warrantyId);
  logActivity(req.user, 'warranties.claim', 'warranty', warrantyId, claimNo);
  res.status(201).json(db.prepare('SELECT * FROM warranty_claims WHERE id = ?').get(Number(info.lastInsertRowid)));
});

financeReportsRouter.put('/warranty-claims/:id', requireAuth, requirePerm('warranties.manage'), (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const status = ['open', 'in_progress', 'resolved', 'rejected'].includes(req.body?.status)
    ? req.body.status
    : 'open';
  const resolution = String(req.body?.resolution || '').trim();
  const resolvedAt = ['resolved', 'rejected'].includes(status) ? new Date().toISOString() : null;
  db.prepare('UPDATE warranty_claims SET status = ?, resolution = ?, resolved_at = ? WHERE id = ?').run(
    status,
    resolution,
    resolvedAt,
    id
  );
  res.json(db.prepare('SELECT * FROM warranty_claims WHERE id = ?').get(id));
});

// ==================== CASH REGISTER ====================
financeReportsRouter.get('/cash/status', requireAuth, requirePerm('cash.manage'), (_req, res) => {
  const db = getDb();
  const activeSession = db
    .prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
    .get() as { id: number } | undefined;
  const sessions = db.prepare('SELECT * FROM cash_sessions ORDER BY id DESC LIMIT 50').all();
  const movements = activeSession
    ? db
        .prepare('SELECT * FROM cash_movements WHERE session_id = ? ORDER BY id DESC LIMIT 200')
        .all(activeSession.id)
    : db.prepare('SELECT * FROM cash_movements ORDER BY id DESC LIMIT 50').all();
  res.json({ activeSession: activeSession || null, sessions, movements });
});

financeReportsRouter.post('/cash/open', requireAuth, requirePerm('cash.manage'), (req: AuthedRequest, res) => {
  const openingBalance = Math.max(0, round2(req.body?.opening_balance || 0));
  try {
    const session = withTransaction((tx) => {
      const open = tx.prepare("SELECT id FROM cash_sessions WHERE status = 'open'").get();
      if (open) throw new Error('A cash register session is already open.');
      const now = new Date().toISOString();
      const sessionNo = nextDocNo('cash', 'CSH');
      const info = tx
        .prepare(
          `INSERT INTO cash_sessions
           (session_no, opened_by, opened_by_name, opening_balance, expected_cash, status, notes, opened_at)
           VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`
        )
        .run(
          sessionNo,
          req.user?.id ?? null,
          req.user?.full_name || '',
          openingBalance,
          openingBalance,
          String(req.body?.notes || '').trim(),
          now
        );
      const id = Number(info.lastInsertRowid);
      if (openingBalance > 0) {
        tx.prepare(
          `INSERT INTO cash_movements
           (session_id, type, amount, direction, description, reference_type, reference_id, user_id, user_name, created_at)
           VALUES (?, 'opening', ?, 'in', 'Opening cash balance', 'cash_session', ?, ?, ?, ?)`
        ).run(id, openingBalance, id, req.user?.id ?? null, req.user?.full_name || '', now);
      }
      return tx.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(id);
    });
    logActivity(req.user, 'cash.open', 'cash_session', (session as { session_no: string }).session_no);
    res.status(201).json(session);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to open session' });
  }
});

financeReportsRouter.post('/cash/movement', requireAuth, requirePerm('cash.manage'), (req: AuthedRequest, res) => {
  const type = req.body?.type === 'withdrawal' ? 'withdrawal' : 'addition';
  const amount = round2(Number(req.body?.amount) || 0);
  const description = String(req.body?.description || '').trim();
  if (amount <= 0 || !description) {
    res.status(400).json({ error: 'Amount and description are required.' });
    return;
  }
  const openSession = getDb()
    .prepare("SELECT id FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
    .get();
  if (!openSession) {
    res.status(400).json({ error: 'Open a cash register session before recording manual cash movements.' });
    return;
  }
  recordCashMovement({
    type,
    amount,
    direction: type === 'addition' ? 'in' : 'out',
    description,
    referenceType: 'manual',
    userId: req.user?.id,
    userName: req.user?.full_name || '',
  });
  res.status(201).json({ ok: true });
});

financeReportsRouter.post('/cash/close', requireAuth, requirePerm('cash.manage'), (req: AuthedRequest, res) => {
  const actualCash = Math.max(0, round2(req.body?.actual_cash || 0));
  const notes = String(req.body?.notes || '').trim();
  try {
    const closed = withTransaction((tx) => {
      const s = tx
        .prepare("SELECT * FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
        .get() as { id: number; expected_cash: number; session_no: string } | undefined;
      if (!s) throw new Error('No open cash register session found.');
      const variance = round2(actualCash - s.expected_cash);
      const now = new Date().toISOString();
      tx.prepare(
        `UPDATE cash_sessions
         SET closed_by = ?, closed_by_name = ?, actual_cash = ?, variance = ?, status = 'closed', notes = notes || ?, closed_at = ?
         WHERE id = ?`
      ).run(
        req.user?.id ?? null,
        req.user?.full_name || '',
        actualCash,
        variance,
        notes ? `\n${notes}` : '',
        now,
        s.id
      );
      return tx.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(s.id);
    });
    logActivity(req.user, 'cash.close', 'cash_session', (closed as { session_no: string }).session_no);
    res.json(closed);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to close session' });
  }
});

// ==================== EXPENSES ====================
financeReportsRouter.get('/expenses', requireAuth, requirePerm('expenses.view'), (req, res) => {
  const db = getDb();
  const from = String(req.query.from || '');
  const to = String(req.query.to || '');
  const category = String(req.query.category || '');
  const where: string[] = [];
  const params: string[] = [];
  if (from) {
    where.push('e.expense_date >= ?');
    params.push(from);
  }
  if (to) {
    where.push('e.expense_date <= ?');
    params.push(to);
  }
  if (category) {
    where.push('e.category = ?');
    params.push(category);
  }
  const rows = db
    .prepare(
      `SELECT e.*, r.ticket_no AS repair_ticket_no, r.brand AS repair_brand, r.model AS repair_model
       FROM expenses e
       LEFT JOIN repairs r ON r.id = e.repair_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY e.expense_date DESC, e.id DESC
       LIMIT 300`
    )
    .all(...params);
  res.json(rows);
});

financeReportsRouter.post('/expenses', requireAuth, requirePerm('expenses.manage'), (req: AuthedRequest, res) => {
  const b = req.body || {};
  const amount = round2(Number(b.amount) || 0);
  const category = String(b.category || '').trim();
  const description = String(b.description || '').trim();
  if (amount <= 0 || !category || !description) {
    res.status(400).json({ error: 'Category, description, and positive amount are required.' });
    return;
  }

  let receiptUrl = '';
  if (b.receipt_url) {
    try {
      receiptUrl = saveBase64Image(String(b.receipt_url), 'exp');
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid receipt image' });
      return;
    }
  }

  const method = ['cash', 'card', 'transfer', 'other'].includes(b.payment_method)
    ? b.payment_method
    : 'cash';
  const now = new Date().toISOString();
  const expenseNo = nextDocNo('expense', 'EXP');

  const created = withTransaction((tx) => {
    const info = tx
      .prepare(
        `INSERT INTO expenses
         (expense_no, category, description, amount, payment_method, expense_date, responsible_name, notes, receipt_url, user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        expenseNo,
        category,
        description,
        amount,
        method,
        String(b.expense_date || now.slice(0, 10)),
        String(b.responsible_name || req.user?.full_name || '').trim(),
        String(b.notes || '').trim(),
        receiptUrl,
        req.user?.id ?? null,
        now
      );
    const id = Number(info.lastInsertRowid);
    if (method === 'cash') {
      recordCashMovement({
        type: 'expense',
        amount,
        direction: 'out',
        description: `Expense ${expenseNo}: ${description}`,
        referenceType: 'expense',
        referenceId: id,
        userId: req.user?.id,
        userName: req.user?.full_name || '',
      });
    }
    return tx.prepare('SELECT * FROM expenses WHERE id = ?').get(id);
  });

  logActivity(req.user, 'expenses.create', 'expense', expenseNo, `${amount} (${category})`);
  res.status(201).json(created);
});

financeReportsRouter.delete('/expenses/:id', requireAuth, requirePerm('expenses.manage'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  try {
    withTransaction((tx) => {
      const existing = tx.prepare('SELECT * FROM expenses WHERE id = ?').get(id) as
        | { id: number; expense_no: string; description: string; amount: number; payment_method: string }
        | undefined;
      if (!existing) {
        throw new Error('NOT_FOUND');
      }
      if (existing.payment_method === 'cash') {
        recordCashMovement({
          type: 'addition',
          amount: existing.amount,
          direction: 'in',
          description: `Reversed deleted expense ${existing.expense_no}: ${existing.description}`,
          referenceType: 'expense_reversal',
          referenceId: existing.id,
          userId: req.user?.id,
          userName: req.user?.full_name || '',
        });
      }
      tx.prepare('DELETE FROM expenses WHERE id = ?').run(id);
    });
    logActivity(req.user, 'expenses.delete', 'expense', id);
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof Error && err.message === 'NOT_FOUND') {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Delete failed' });
  }
});

// ==================== DASHBOARD (100% REAL SQL DATA + LOCAL TIMEZONE PERIOD FILTERS) ====================
function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getLocalPeriodBounds(period: string): { key: 'today' | 'week' | 'month' | 'all'; startMs: number; endMs: number; startDate: string; endDate: string } {
  const now = new Date();
  const endMs = now.getTime();
  const endDate = toLocalDateStr(now);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);

  if (period === 'week') {
    // Monday midnight local time
    const dow = startOfToday.getDay(); // 0=Sun, 1=Mon...
    const diff = dow === 0 ? 6 : dow - 1;
    const monday = new Date(startOfToday);
    monday.setDate(monday.getDate() - diff);
    return { key: 'week', startMs: monday.getTime(), endMs, startDate: toLocalDateStr(monday), endDate };
  }
  if (period === 'month') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return { key: 'month', startMs: first.getTime(), endMs, startDate: toLocalDateStr(first), endDate };
  }
  if (period === 'all') {
    return { key: 'all', startMs: 0, endMs: endMs + 86400000, startDate: '1970-01-01', endDate: '2999-12-31' };
  }
  return { key: 'today', startMs: startOfToday.getTime(), endMs, startDate: endDate, endDate };
}

function inLocalBounds(isoOrDate: string | null | undefined, bounds: { key: string; startMs: number; endMs: number; startDate: string; endDate: string }): boolean {
  if (bounds.key === 'all') return true;
  if (!isoOrDate) return false;
  const s = String(isoOrDate);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s >= bounds.startDate && s <= bounds.endDate;
  }
  const t = new Date(s).getTime();
  if (Number.isNaN(t)) return false;
  return t >= bounds.startMs && t <= bounds.endMs;
}

financeReportsRouter.get('/dashboard', requireAuth, (req, res) => {
  const db = getDb();
  const bounds = getLocalPeriodBounds(String(req.query.period || 'today').toLowerCase());
  const todayBounds = getLocalPeriodBounds('today');
  const monthBounds = getLocalPeriodBounds('month');

  // Pull non-cancelled sales & sale_items for exact local-timezone accounting (preserving FIFO cost & returns)
  const allSales = db
    .prepare(
      `SELECT s.id, s.invoice_no, s.customer_name, s.total, s.sale_discount, s.paid_amount, s.remaining_balance, s.payment_status, s.status, s.created_at
       FROM sales s
       WHERE s.status != 'cancelled'
       ORDER BY s.id DESC`
    )
    .all() as Array<{
      id: number;
      invoice_no: string;
      customer_name: string;
      total: number;
      sale_discount: number;
      paid_amount: number;
      remaining_balance: number;
      payment_status: string;
      status: string;
      created_at: string;
    }>;

  const saleAggRows = db
    .prepare(
      `SELECT si.sale_id,
              SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0) - si.cost_price)) AS gp,
              SUM(si.unit_price * si.quantity - si.discount) AS gross_net,
              SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0))) AS kept_net
       FROM sale_items si
       GROUP BY si.sale_id`
    )
    .all() as Array<{ sale_id: number; gp: number; gross_net: number; kept_net: number }>;
  const saleAggMap = new Map(saleAggRows.map((r) => [r.sale_id, r]));

  const calcSaleProfit = (s: { id: number; sale_discount: number }) => {
    const agg = saleAggMap.get(s.id);
    if (!agg) return 0;
    const disc = agg.gross_net > 0 ? s.sale_discount * (agg.kept_net / agg.gross_net) : 0;
    return (agg.gp || 0) - disc;
  };

  let periodSales = 0;
  let periodSalesCount = 0;
  let periodSalesGp = 0;
  let todaySales = 0;
  let monthlySales = 0;
  let totalSales = 0;
  let totalSalesGp = 0;

  for (const s of allSales) {
    const gp = calcSaleProfit(s);
    const tNet = Number(s.total) || 0;
    totalSales += tNet;
    totalSalesGp += gp;
    if (inLocalBounds(s.created_at, todayBounds)) todaySales += tNet;
    if (inLocalBounds(s.created_at, monthBounds)) monthlySales += tNet;
    if (inLocalBounds(s.created_at, bounds)) {
      periodSales += tNet;
      periodSalesCount += 1;
      periodSalesGp += gp;
    }
  }

  const allRepairs = db
    .prepare(
      `SELECT id, ticket_no, customer_name, brand, model, status, total_price, parts_cost, remaining_balance, created_at
       FROM repairs
       ORDER BY id DESC`
    )
    .all() as Array<{
      id: number;
      ticket_no: string;
      customer_name: string;
      brand: string;
      model: string;
      status: string;
      total_price: number;
      parts_cost: number;
      remaining_balance: number;
      created_at: string;
    }>;

  let periodRepairsRevenue = 0;
  let periodRepairsCost = 0;
  let periodRepairsCount = 0;
  let allRepairsRev = 0;
  let allRepairsCost = 0;
  let pendingRepairs = 0;
  let completedRepairs = 0;

  for (const r of allRepairs) {
    if (!['cancelled', 'failed'].includes(r.status)) {
      allRepairsRev += Number(r.total_price) || 0;
      allRepairsCost += Number(r.parts_cost) || 0;
      if (inLocalBounds(r.created_at, bounds)) {
        periodRepairsRevenue += Number(r.total_price) || 0;
        periodRepairsCost += Number(r.parts_cost) || 0;
        periodRepairsCount += 1;
      }
    }
    if (!['delivered', 'cancelled', 'failed'].includes(r.status)) {
      pendingRepairs += 1;
    }
    if (['ready', 'delivered'].includes(r.status)) {
      completedRepairs += 1;
    }
  }

  const allExpenses = db
    .prepare('SELECT amount, category, expense_date, created_at FROM expenses')
    .all() as Array<{ amount: number; category: string; expense_date: string; created_at: string }>;

  let periodOperatingExpenses = 0;
  let periodRepairLosses = 0;
  let allOperatingExpenses = 0;
  let allRepairLosses = 0;

  for (const e of allExpenses) {
    const amt = Number(e.amount) || 0;
    const isLoss = e.category === 'Repair Loss';
    if (isLoss) allRepairLosses += amt;
    else allOperatingExpenses += amt;
    if (inLocalBounds(e.expense_date || e.created_at, bounds)) {
      if (isLoss) periodRepairLosses += amt;
      else periodOperatingExpenses += amt;
    }
  }

  const allPurchases = db
    .prepare("SELECT id, invoice_no, supplier_name, total, remaining_balance, payment_status, status, purchase_date, created_at FROM purchases ORDER BY id DESC")
    .all() as Array<{
      id: number;
      invoice_no: string;
      supplier_name: string;
      total: number;
      remaining_balance: number;
      payment_status: string;
      status: string;
      purchase_date: string;
      created_at: string;
    }>;

  let periodPurchases = 0;
  let periodPurchasesCount = 0;
  for (const pu of allPurchases) {
    if (pu.status !== 'cancelled' && inLocalBounds(pu.purchase_date || pu.created_at, bounds)) {
      periodPurchases += Number(pu.total) || 0;
      periodPurchasesCount += 1;
    }
  }

  const periodExpenses = round2(periodOperatingExpenses + periodRepairLosses);
  const periodGrossProfit = round2(periodSalesGp + periodRepairsRevenue - periodRepairsCost);
  const periodNetProfit = round2(periodGrossProfit - periodExpenses);

  const totalExpenses = round2(allOperatingExpenses + allRepairLosses);
  const totalProfit = round2(totalSalesGp + allRepairsRev - allRepairsCost);
  const netProfit = round2(totalProfit - totalExpenses);

  // Current-state values (never period-filtered!)
  const openCash = db
    .prepare("SELECT expected_cash FROM cash_sessions WHERE status = 'open' ORDER BY id DESC LIMIT 1")
    .get() as { expected_cash: number } | undefined;
  const cashBalance = openCash ? round2(openCash.expected_cash) : 0;

  const customerDebts = round2(
    ((
      db.prepare("SELECT COALESCE(SUM(remaining_balance), 0) AS v FROM sales WHERE status != 'cancelled'").get() as { v: number }
    ).v || 0) +
      ((
        db.prepare("SELECT COALESCE(SUM(remaining_balance), 0) AS v FROM repairs WHERE status NOT IN ('cancelled','failed')").get() as { v: number }
      ).v || 0)
  );
  const supplierDebts = round2(
    (
      db.prepare("SELECT COALESCE(SUM(remaining_balance), 0) AS v FROM purchases WHERE status != 'cancelled'").get() as { v: number }
    ).v || 0
  );

  const prodVal = (
    db
      .prepare(
        `SELECT COALESCE(SUM(sb.remaining_qty * sb.unit_cost), 0) AS v
         FROM stock_batches sb
         JOIN products p ON p.id = sb.item_id
         WHERE sb.item_type = 'product' AND sb.remaining_qty > 0 AND p.status = 'active'`
      )
      .get() as { v: number }
  ).v;
  const partVal = (
    db
      .prepare(
        `SELECT COALESCE(SUM(sb.remaining_qty * sb.unit_cost), 0) AS v
         FROM stock_batches sb
         JOIN spare_parts sp ON sp.id = sb.item_id
         WHERE sb.item_type = 'spare_part' AND sb.remaining_qty > 0 AND COALESCE(sp.status, 'active') = 'active'`
      )
      .get() as { v: number }
  ).v;
  const inventoryValue = round2((prodVal || 0) + (partVal || 0));

  const lowStockProducts = db
    .prepare("SELECT id, name, quantity, min_stock FROM products WHERE status = 'active' AND quantity > 0 AND quantity <= min_stock ORDER BY quantity ASC LIMIT 10")
    .all();
  const outOfStockProducts = db
    .prepare("SELECT id, name, quantity, min_stock FROM products WHERE status = 'active' AND quantity <= 0 ORDER BY id DESC LIMIT 10")
    .all();
  const lowStockParts = db
    .prepare("SELECT id, name, available_qty, min_stock FROM spare_parts WHERE COALESCE(status, 'active') = 'active' AND available_qty <= min_stock ORDER BY available_qty ASC LIMIT 10")
    .all();

  // Dynamic chart aligned with selected local-timezone period
  const chartDays: Array<{ date: string; sales: number; repairs: number; expenses: number; profit: number }> = [];
  const addBucket = (label: string, testFn: (isoOrDate: string) => boolean) => {
    let ds = 0;
    let dgp = 0;
    let drRev = 0;
    let drCost = 0;
    let de = 0;
    for (const s of allSales) {
      if (testFn(s.created_at)) {
        ds += Number(s.total) || 0;
        dgp += calcSaleProfit(s);
      }
    }
    for (const r of allRepairs) {
      if (!['cancelled', 'failed'].includes(r.status) && testFn(r.created_at)) {
        drRev += Number(r.total_price) || 0;
        drCost += Number(r.parts_cost) || 0;
      }
    }
    for (const e of allExpenses) {
      if (testFn(e.expense_date || e.created_at)) {
        de += Number(e.amount) || 0;
      }
    }
    chartDays.push({
      date: label,
      sales: round2(ds),
      repairs: round2(drRev),
      expenses: round2(de),
      profit: round2(dgp + drRev - drCost - de),
    });
  };

  if (bounds.key === 'today') {
    const todayStr = todayBounds.startDate;
    for (const h of [0, 3, 6, 9, 12, 15, 18, 21]) {
      const startH = new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate(), h, 0, 0).getTime();
      const endH = startH + 3 * 3600 * 1000 - 1;
      addBucket(`${String(h).padStart(2, '0')}:00`, (val) => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return val === todayStr && h === 12;
        const ms = new Date(val).getTime();
        return ms >= startH && ms <= endH;
      });
    }
  } else if (bounds.key === 'week') {
    const base = new Date(bounds.startMs);
    for (let i = 0; i < 7; i++) {
      const d = new Date(base);
      d.setDate(d.getDate() + i);
      const dayKey = toLocalDateStr(d);
      addBucket(dayKey.slice(5), (val) => {
        const vk = /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : toLocalDateStr(new Date(val));
        return vk === dayKey;
      });
    }
  } else if (bounds.key === 'month') {
    const now = new Date();
    const days = now.getDate();
    for (let i = 1; i <= days; i++) {
      const d = new Date(now.getFullYear(), now.getMonth(), i);
      const dayKey = toLocalDateStr(d);
      addBucket(String(i).padStart(2, '0'), (val) => {
        const vk = /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : toLocalDateStr(new Date(val));
        return vk === dayKey;
      });
    }
  } else {
    // All time: last 12 calendar months
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const mk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      addBucket(mk, (val) => {
        const vk = /^\d{4}-\d{2}-\d{2}$/.test(val) ? val : toLocalDateStr(new Date(val));
        return vk.slice(0, 7) === mk;
      });
    }
  }

  res.json({
    period: bounds.key,
    periodBounds: { startDate: bounds.startDate, endDate: bounds.endDate },
    kpis: {
      // Period-filtered metrics
      periodSales: round2(periodSales),
      periodSalesCount,
      periodGrossProfit,
      periodNetProfit,
      periodExpenses,
      periodOperatingExpenses: round2(periodOperatingExpenses),
      periodRepairLosses: round2(periodRepairLosses),
      periodPurchases: round2(periodPurchases),
      periodPurchasesCount,
      periodRepairsRevenue: round2(periodRepairsRevenue),
      periodRepairsCount,
      // Backward-compatible totals
      totalSales: round2(totalSales),
      todaySales: round2(todaySales),
      monthlySales: round2(monthlySales),
      totalProfit,
      netProfit,
      totalExpenses,
      operatingExpenses: round2(allOperatingExpenses),
      repairLosses: round2(allRepairLosses),
      // Current-state metrics
      cashBalance,
      hasOpenCashSession: Boolean(openCash),
      customerDebts,
      supplierDebts,
      inventoryValue,
      lowStockCount: (db.prepare("SELECT COUNT(*) AS c FROM products WHERE status='active' AND quantity > 0 AND quantity <= min_stock").get() as { c: number }).c,
      outOfStockCount: (db.prepare("SELECT COUNT(*) AS c FROM products WHERE status='active' AND quantity <= 0").get() as { c: number }).c,
      lowPartsCount: (db.prepare("SELECT COUNT(*) AS c FROM spare_parts WHERE COALESCE(status, 'active') = 'active' AND available_qty <= min_stock").get() as { c: number }).c,
      pendingRepairs,
      completedRepairs,
    },
    chart: chartDays,
    recentSales: allSales.filter((s) => inLocalBounds(s.created_at, bounds)).slice(0, 6),
    recentPurchases: allPurchases.filter((p) => inLocalBounds(p.purchase_date || p.created_at, bounds)).slice(0, 6),
    recentRepairs: allRepairs.filter((r) => inLocalBounds(r.created_at, bounds)).slice(0, 6),
    alerts: {
      lowStockProducts,
      outOfStockProducts,
      lowStockParts,
    },
  });
});

// ==================== COMPREHENSIVE REPORTS ====================
financeReportsRouter.get('/reports', requireAuth, requirePerm('reports.view'), (req, res) => {
  const db = getDb();
  const from = String(req.query.from || '2000-01-01');
  const to = String(req.query.to || '2099-12-31');

  const salesSummary = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS revenue, COALESCE(SUM(paid_amount), 0) AS collected,
              COALESCE(SUM(remaining_balance), 0) AS credit, COALESCE(SUM(sale_discount + item_discount_total), 0) AS discounts,
              COALESCE(SUM(tax_amount), 0) AS taxes
       FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?`
    )
    .get(from, to) as Record<string, number>;

  const cogsRow = db
    .prepare(
      `SELECT COALESCE(SUM((si.quantity - si.returned_qty) * si.cost_price), 0) AS cogs,
              COALESCE(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0))), 0) AS net_sales
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?`
    )
    .get(from, to) as { cogs: number; net_sales: number };

  const repairSummary = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total_price), 0) AS revenue, COALESCE(SUM(parts_cost), 0) AS parts_cost,
              COALESCE(SUM(labor_cost), 0) AS labor_revenue, COALESCE(SUM(paid_amount), 0) AS collected
       FROM repairs WHERE status NOT IN ('cancelled','failed') AND substr(created_at, 1, 10) BETWEEN ? AND ?`
    )
    .get(from, to) as Record<string, number>;

  const failedRepairs = db
    .prepare(
      `SELECT e.expense_no, e.amount AS loss_amount, e.description, e.expense_date, e.responsible_name,
              r.ticket_no, r.brand, r.model, r.customer_name
       FROM expenses e
       LEFT JOIN repairs r ON r.id = e.repair_id
       WHERE e.category = 'Repair Loss' AND e.expense_date BETWEEN ? AND ?
       ORDER BY e.id DESC`
    )
    .all(from, to);

  const returnsTotal = (
    db
      .prepare("SELECT COALESCE(SUM(total_refund), 0) AS v FROM returns WHERE type IN ('sale_return','exchange') AND substr(created_at, 1, 10) BETWEEN ? AND ?")
      .get(from, to) as { v: number }
  ).v;

  const operatingExpenses = round2(
    (
      db
        .prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE category != 'Repair Loss' AND expense_date BETWEEN ? AND ?")
        .get(from, to) as { v: number }
    ).v || 0
  );
  const repairLosses = round2(
    (
      db
        .prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE category = 'Repair Loss' AND expense_date BETWEEN ? AND ?")
        .get(from, to) as { v: number }
    ).v || 0
  );
  const expensesTotal = round2(operatingExpenses + repairLosses);

  const purchasesSummary = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(paid_amount), 0) AS paid,
              COALESCE(SUM(remaining_balance), 0) AS remaining
       FROM purchases WHERE status != 'cancelled' AND purchase_date BETWEEN ? AND ?`
    )
    .get(from, to) as Record<string, number>;

  const bestSellers = db
    .prepare(
      `SELECT si.product_id, si.product_name, si.sku,
              SUM(si.quantity - si.returned_qty) AS qty_sold,
              ROUND(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0))), 2) AS revenue,
              ROUND(SUM((si.quantity - si.returned_qty) * ((si.unit_price * si.quantity - si.discount) / NULLIF(si.quantity, 0) - si.cost_price)), 2) AS profit
       FROM sale_items si JOIN sales s ON s.id = si.sale_id
       WHERE s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY si.product_id
       ORDER BY qty_sold DESC LIMIT 20`
    )
    .all(from, to);

  const slowMovers = db
    .prepare(
      `SELECT p.id, p.name, p.sku, p.quantity, p.purchase_price, p.selling_price,
              COALESCE((SELECT SUM(si.quantity - si.returned_qty) FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE si.product_id = p.id AND s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?), 0) AS qty_sold
       FROM products p WHERE p.status = 'active' AND p.quantity > 0
       ORDER BY qty_sold ASC, p.quantity DESC LIMIT 20`
    )
    .all(from, to);

  const techPerformance = db
    .prepare(
      `SELECT COALESCE(NULLIF(technician_name, ''), 'Unassigned') AS technician,
              COUNT(*) AS tickets,
              SUM(CASE WHEN status IN ('ready','delivered') THEN 1 ELSE 0 END) AS completed,
              ROUND(SUM(total_price), 2) AS revenue,
              ROUND(SUM(total_price - parts_cost), 2) AS profit
        FROM repairs WHERE status NOT IN ('cancelled','failed') AND substr(created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY technician ORDER BY revenue DESC`
    )
    .all(from, to);

  const employeeSales = db
    .prepare(
      `SELECT COALESCE(NULLIF(cashier_name, ''), 'Unknown') AS employee,
              COUNT(*) AS sales_count, ROUND(SUM(total), 2) AS revenue
       FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY employee ORDER BY revenue DESC`
    )
    .all(from, to);

  const expensesByCategory = db
    .prepare(
      'SELECT category, COUNT(*) AS count, ROUND(SUM(amount), 2) AS total FROM expenses WHERE expense_date BETWEEN ? AND ? GROUP BY category ORDER BY total DESC'
    )
    .all(from, to);

  const dailyBreakdown = db
    .prepare(
      `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS count, ROUND(SUM(total), 2) AS total
       FROM sales WHERE status != 'cancelled' AND substr(created_at, 1, 10) BETWEEN ? AND ?
       GROUP BY day ORDER BY day DESC LIMIT 60`
    )
    .all(from, to);

  const rangeSaleDiscounts = (
    db
      .prepare(
        `SELECT COALESCE(SUM(
           CASE WHEN agg.gross_net > 0
                THEN s.sale_discount * (agg.kept_net / agg.gross_net)
                ELSE 0
           END
         ), 0) AS v
         FROM sales s
         JOIN (
           SELECT sale_id,
                  SUM(unit_price * quantity - discount) AS gross_net,
                  SUM((quantity - returned_qty) * ((unit_price * quantity - discount) / NULLIF(quantity, 0))) AS kept_net
           FROM sale_items
           GROUP BY sale_id
         ) agg ON agg.sale_id = s.id
         WHERE s.status != 'cancelled' AND substr(s.created_at, 1, 10) BETWEEN ? AND ?`
      )
      .get(from, to) as { v: number }
  ).v;
  const netSalesAfterDiscount = round2((cogsRow.net_sales || 0) - (rangeSaleDiscounts || 0));
  const grossProfit = round2((netSalesAfterDiscount - cogsRow.cogs) + (repairSummary.revenue - repairSummary.parts_cost));
  const netProfit = round2(grossProfit - expensesTotal);

  const inventoryValuation = {
    productsQty: (db.prepare("SELECT COALESCE(SUM(quantity), 0) AS v FROM products WHERE status='active'").get() as { v: number }).v,
    productsCostValue: round2(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(sb.remaining_qty * sb.unit_cost), 0) AS v
             FROM stock_batches sb JOIN products p ON p.id = sb.item_id
             WHERE sb.item_type = 'product' AND sb.remaining_qty > 0 AND p.status = 'active'`
          )
          .get() as { v: number }
      ).v || 0
    ),
    productsRetailValue: round2((db.prepare("SELECT COALESCE(SUM(quantity * selling_price), 0) AS v FROM products WHERE status='active'").get() as { v: number }).v),
    phonesQty: (db.prepare("SELECT COALESCE(SUM(quantity), 0) AS v FROM products WHERE status='active' AND product_type='phone'").get() as { v: number }).v,
    phonesCostValue: round2(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(sb.remaining_qty * sb.unit_cost), 0) AS v
             FROM stock_batches sb JOIN products p ON p.id = sb.item_id
             WHERE sb.item_type = 'product' AND sb.remaining_qty > 0 AND p.status = 'active' AND p.product_type = 'phone'`
          )
          .get() as { v: number }
      ).v || 0
    ),
    phonesRetailValue: round2((db.prepare("SELECT COALESCE(SUM(quantity * selling_price), 0) AS v FROM products WHERE status='active' AND product_type='phone'").get() as { v: number }).v),
    accessoriesQty: (db.prepare("SELECT COALESCE(SUM(quantity), 0) AS v FROM products WHERE status='active' AND product_type='accessory'").get() as { v: number }).v,
    accessoriesCostValue: round2(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(sb.remaining_qty * sb.unit_cost), 0) AS v
             FROM stock_batches sb JOIN products p ON p.id = sb.item_id
             WHERE sb.item_type = 'product' AND sb.remaining_qty > 0 AND p.status = 'active' AND p.product_type = 'accessory'`
          )
          .get() as { v: number }
      ).v || 0
    ),
    accessoriesRetailValue: round2((db.prepare("SELECT COALESCE(SUM(quantity * selling_price), 0) AS v FROM products WHERE status='active' AND product_type='accessory'").get() as { v: number }).v),
    sparePartsQty: (db.prepare("SELECT COALESCE(SUM(available_qty), 0) AS v FROM spare_parts WHERE COALESCE(status, 'active') = 'active'").get() as { v: number }).v,
    sparePartsCostValue: round2(
      (
        db
          .prepare(
            `SELECT COALESCE(SUM(sb.remaining_qty * sb.unit_cost), 0) AS v
             FROM stock_batches sb JOIN spare_parts sp ON sp.id = sb.item_id
             WHERE sb.item_type = 'spare_part' AND sb.remaining_qty > 0`
          )
          .get() as { v: number }
      ).v || 0
    ),
    sparePartsRetailValue: round2((db.prepare("SELECT COALESCE(SUM(available_qty * selling_price), 0) AS v FROM spare_parts WHERE COALESCE(status, 'active') = 'active'").get() as { v: number }).v),
  };

  res.json({
    range: { from, to },
    salesSummary,
    repairSummary,
    failedRepairs,
    purchasesSummary,
    profit: {
      netSales: netSalesAfterDiscount,
      saleDiscounts: round2(rangeSaleDiscounts || 0),
      cogs: round2(cogsRow.cogs),
      returnsTotal: round2(returnsTotal),
      repairRevenue: round2(repairSummary.revenue),
      repairPartsCost: round2(repairSummary.parts_cost),
      grossProfit,
      operatingExpenses,
      repairLosses,
      expensesTotal,
      netProfit,
    },
    inventoryValuation,
    bestSellers,
    slowMovers,
    techPerformance,
    employeeSales,
    expensesByCategory,
    dailyBreakdown,
  });
});
