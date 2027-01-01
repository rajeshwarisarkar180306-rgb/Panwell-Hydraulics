'use strict';

const { getDb } = require('./db');
const {
  sendJson,
  sendError,
  readJsonBody,
  slugify,
  safeJsonParse,
  toCsv,
  isoDateOffset,
  computeVariantStatus,
  cleanSpecs,
  buildLabelFromSpecs
} = require('./utils');

const DELAY_REASONS = [
  'Material Shortage',
  'Machine Breakdown',
  'Manpower Shortage',
  'Waiting for QC / Inspection',
  'Rework Required',
  'Drawing / Customer Hold',
  'Power / Utility Cut'
];

const MACHINE_GROUP_ORDER = ['M1TR', 'CNC', 'LATHE', 'GRINDING', 'FABRICATION', 'ASSEMBLY ONGOING'];

function getDemandByVariant(db) {
  const rows = db.prepare(`
    SELECT ar.variant_id, SUM(ar.qty_needed) AS total_needed,
           GROUP_CONCAT(wo.order_no, ', ') AS orders
    FROM assembly_requirements ar
    JOIN work_orders wo ON wo.id = ar.order_id
    WHERE wo.status IN ('Planned', 'In Progress', 'Delayed')
    GROUP BY ar.variant_id
  `).all();
  const map = new Map();
  for (const r of rows) {
    map.set(r.variant_id, { totalNeeded: Number(r.total_needed) || 0, orders: r.orders || '' });
  }
  return map;
}

function getAllCategories(db) {
  const rows = db.prepare(`
    SELECT c.*,
      (SELECT COUNT(*) FROM inventory_items i WHERE i.category_id = c.id) AS direct_item_count,
      (SELECT COUNT(*) FROM item_variants v JOIN inventory_items i ON i.id = v.item_id WHERE i.category_id = c.id) AS direct_variant_count
    FROM categories c
    ORDER BY c.sort_order ASC, c.name ASC
  `).all();
  return rows.map(r => ({
    ...r,
    spec_template: safeJsonParse(r.spec_template_json, [])
  }));
}

function getDescendantCategoryIds(categories, rootId) {
  const ids = new Set([Number(rootId)]);
  let added = true;
  while (added) {
    added = false;
    for (const c of categories) {
      if (c.parent_id && ids.has(Number(c.parent_id)) && !ids.has(Number(c.id))) {
        ids.add(Number(c.id));
        added = true;
      }
    }
  }
  return [...ids];
}

function buildEnrichedVariants(db) {
  const demandMap = getDemandByVariant(db);
  const categories = getAllCategories(db);
  const catById = new Map(categories.map(c => [c.id, c]));

  const rows = db.prepare(`
    SELECT
      v.id, v.item_id, v.sku, v.label, v.specs_json, v.qty_on_hand, v.reorder_threshold,
      v.unit_cost, v.needs_reorder_flag, v.ordered_qty, v.ordered_at, v.updated_at,
      i.name AS item_name, i.item_code, i.unit, i.supplier, i.location, i.category_id, i.notes AS item_notes
    FROM item_variants v
    JOIN inventory_items i ON i.id = v.item_id
    ORDER BY i.name ASC, v.id ASC
  `).all();

  return rows.map(r => {
    const cat = catById.get(r.category_id);
    const parentCat = cat && cat.parent_id ? catById.get(cat.parent_id) : null;
    const dem = demandMap.get(r.id) || { totalNeeded: 0, orders: '' };
    const status = computeVariantStatus(r, dem.totalNeeded);
    const netAvailable = Number(r.qty_on_hand) - dem.totalNeeded;
    const targetStock = Math.max(Number(r.reorder_threshold) * 2, dem.totalNeeded + Number(r.reorder_threshold));
    const suggestedQty = status === 'In Stock'
      ? 0
      : Math.max(1, Math.ceil(targetStock - Number(r.qty_on_hand) - Number(r.ordered_qty || 0)));

    const reasons = [];
    if (Number(r.qty_on_hand) <= 0) reasons.push('Out of Stock');
    else if (Number(r.qty_on_hand) <= Number(r.reorder_threshold)) reasons.push('Below Reorder Level');
    if (dem.totalNeeded > 0 && netAvailable < 0) reasons.push(`Short ${Math.abs(netAvailable)} for Upcoming Orders`);
    else if (dem.totalNeeded > 0 && netAvailable < Number(r.reorder_threshold) * 0.5) reasons.push('Low After Upcoming Demand');
    if (r.needs_reorder_flag) reasons.push('Flagged Manually');

    return {
      ...r,
      specs: safeJsonParse(r.specs_json, {}),
      category_name: cat ? cat.name : 'General',
      parent_category_id: parentCat ? parentCat.id : null,
      parent_category_name: parentCat ? parentCat.name : null,
      category_path: parentCat ? `${parentCat.name} › ${cat.name}` : (cat ? cat.name : 'General'),
      upcoming_demand: dem.totalNeeded,
      demand_orders: dem.orders,
      net_available: netAvailable,
      status,
      suggested_order_qty: suggestedQty,
      alert_reasons: reasons
    };
  });
}

function getDashboardData(db) {
  const variants = buildEnrichedVariants(db);
  const outOfStock = variants.filter(v => v.status === 'Out of Stock');
  const critical = variants.filter(v => v.status === 'Critical');
  const low = variants.filter(v => v.status === 'Low Stock');
  const reorderAlerts = variants
    .filter(v => v.status !== 'In Stock')
    .sort((a, b) => {
      const rank = { 'Out of Stock': 0, 'Critical': 1, 'Low Stock': 2 };
      return (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.net_available - b.net_available;
    });

  const dueSoonLimit = isoDateOffset(5);
  const dueSoonOrders = db.prepare(`
    SELECT * FROM work_orders
    WHERE status IN ('Planned', 'In Progress', 'Delayed')
      AND due_date <= ?
    ORDER BY
      CASE status WHEN 'Delayed' THEN 0 ELSE 1 END,
      due_date ASC
  `).all(dueSoonLimit);

  const machines = db.prepare(`
    SELECT m.*, COALESCE(e.name, NULLIF(m.employee_text, '')) AS employee_name, COALESCE(wo.order_no, NULLIF(m.order_text, '')) AS order_no, wo.customer_name
    FROM machines m
    LEFT JOIN employees e ON e.id = m.employee_id
    LEFT JOIN work_orders wo ON wo.id = m.order_id
  `).all();

  const activeMachines = machines.filter(m => m.status === 'Running' || m.status === 'Delayed');
  const delayedMachines = machines.filter(m => m.status === 'Delayed');
  const idleMachines = machines.filter(m => m.status === 'Idle');

  const readyRows = db.prepare(`
    SELECT * FROM work_orders WHERE status = 'Ready to Dispatch' ORDER BY due_date ASC, ready_at ASC
  `).all();
  const readyPowerpacks = readyRows.filter(r => r.product_type === 'Powerpack').reduce((s, r) => s + Number(r.quantity || 1), 0);
  const readyCylinders = readyRows.filter(r => r.product_type === 'Cylinder').reduce((s, r) => s + Number(r.quantity || 1), 0);

  const recentMovements = db.prepare(`
    SELECT sm.*, v.sku, v.label AS variant_label, i.name AS item_name, i.unit
    FROM stock_movements sm
    JOIN item_variants v ON v.id = sm.variant_id
    JOIN inventory_items i ON i.id = v.item_id
    ORDER BY sm.id DESC
    LIMIT 8
  `).all();

  return {
    kpis: {
      lowStockCount: reorderAlerts.length,
      outOfStockCount: outOfStock.length,
      criticalCount: critical.length,
      lowOnlyCount: low.length,
      ordersDueSoonCount: dueSoonOrders.length,
      delayedOrdersCount: dueSoonOrders.filter(o => o.status === 'Delayed').length,
      activeMachinesCount: activeMachines.length,
      totalMachinesCount: machines.length,
      delayedMachinesCount: delayedMachines.length,
      idleMachinesCount: idleMachines.length,
      readyOrdersCount: readyRows.length,
      readyPowerpacks,
      readyCylinders,
      totalVariantsCount: variants.length
    },
    reorderAlerts: reorderAlerts.slice(0, 6),
    dueSoonOrders: dueSoonOrders.slice(0, 6),
    delayedMachines,
    readyToDispatch: readyRows.slice(0, 5),
    recentMovements
  };
}

function generateUniqueSku(db, prefix, label) {
  const cleanPrefix = slugify(prefix).toUpperCase().replace(/-/g, '').slice(0, 6) || 'PH';
  const cleanLabel = slugify(label).toUpperCase().replace(/-/g, '').slice(0, 8) || 'SPEC';
  let base = `${cleanPrefix}-${cleanLabel}`;
  let candidate = base;
  let counter = 1;
  while (db.prepare('SELECT 1 FROM item_variants WHERE sku = ?').get(candidate)) {
    counter += 1;
    candidate = `${base}-${counter}`;
  }
  return candidate;
}

// Stock that came in, filtered by arrival date and an optional search word
function getReceived(db, params) {
  const rows = db.prepare(`
    SELECT sm.id, COALESCE(sm.received_on, date(sm.created_at, 'localtime')) AS date,
           i.name AS item_name, v.label AS variant_label, v.sku, c.name AS category,
           COALESCE(sm.supplier, i.supplier) AS supplier, sm.quantity, i.unit, sm.rate,
           sm.reference_no, sm.actor_name, sm.note
    FROM stock_movements sm
    JOIN item_variants v ON v.id = sm.variant_id
    JOIN inventory_items i ON i.id = v.item_id
    JOIN categories c ON c.id = i.category_id
    WHERE sm.movement_type = 'IN' AND COALESCE(sm.reference_no, '') <> 'OPENING'
    ORDER BY date DESC, sm.id DESC
  `).all();
  const from = params.get('from') || '';
  const to = params.get('to') || '';
  const q = String(params.get('q') || '').trim().toLowerCase();
  return rows.filter(r =>
    (!from || r.date >= from) && (!to || r.date <= to) &&
    (!q || `${r.item_name} ${r.variant_label} ${r.sku} ${r.category} ${r.supplier || ''} ${r.reference_no || ''}`.toLowerCase().includes(q)));
}

async function handleApi(req, res, pathname, searchParams) {
  const db = getDb();
  const method = req.method;

  try {
    // 1. Bootstrap
    if (method === 'GET' && pathname === '/api/bootstrap') {
      const employees = db.prepare('SELECT * FROM employees WHERE active = 1 ORDER BY name ASC').all();
      const dash = getDashboardData(db);
      return sendJson(res, 200, {
        employees,
        delayReasons: DELAY_REASONS,
        roles: ['Owner', 'Supervisor', 'Storekeeper'],
        counts: {
          reorderAlerts: dash.kpis.lowStockCount,
          delayedMachines: dash.kpis.delayedMachinesCount,
          readyToDispatch: dash.kpis.readyOrdersCount
        }
      });
    }

    // 2. Dashboard
    if (method === 'GET' && pathname === '/api/dashboard') {
      return sendJson(res, 200, getDashboardData(db));
    }

    // 3. Categories
    if (method === 'GET' && pathname === '/api/categories') {
      const categories = getAllCategories(db);
      return sendJson(res, 200, { categories });
    }

    if (method === 'POST' && pathname === '/api/categories') {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      if (!name) return sendError(res, 400, 'Category name is required.');
      const parentId = body.parent_id ? Number(body.parent_id) : null;
      if (parentId) {
        const parent = db.prepare('SELECT id FROM categories WHERE id = ?').get(parentId);
        if (!parent) return sendError(res, 400, 'Parent category not found.');
      }
      let slug = slugify(parentId ? `${parentId}-${name}` : name);
      let idx = 1;
      while (db.prepare('SELECT 1 FROM categories WHERE slug = ?').get(slug)) {
        idx += 1;
        slug = `${slugify(name)}-${idx}`;
      }
      const template = Array.isArray(body.spec_template)
        ? body.spec_template.map(s => String(s).trim()).filter(Boolean)
        : String(body.spec_template || '').split(',').map(s => s.trim()).filter(Boolean);
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
      const result = db.prepare(`
        INSERT INTO categories (parent_id, name, slug, description, spec_template_json, sort_order)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(parentId, name, slug, String(body.description || '').trim(), JSON.stringify(template), maxSort + 10);
      const created = db.prepare('SELECT * FROM categories WHERE id = ?').get(result.lastInsertRowid);
      return sendJson(res, 201, { category: { ...created, spec_template: template } });
    }

    // 4. Inventory list
    if (method === 'GET' && pathname === '/api/inventory') {
      const categories = getAllCategories(db);
      const items = db.prepare('SELECT * FROM inventory_items ORDER BY name ASC').all();
      let variants = buildEnrichedVariants(db);

      const categoryId = searchParams.get('categoryId');
      if (categoryId && categoryId !== 'all') {
        const allowedIds = new Set(getDescendantCategoryIds(categories, Number(categoryId)));
        variants = variants.filter(v => allowedIds.has(Number(v.category_id)));
      }

      const statusFilter = searchParams.get('status');
      if (statusFilter && statusFilter !== 'all') {
        if (statusFilter === 'attention') {
          variants = variants.filter(v => v.status !== 'In Stock');
        } else {
          variants = variants.filter(v => v.status === statusFilter);
        }
      }

      const q = String(searchParams.get('q') || '').trim().toLowerCase();
      if (q) {
        variants = variants.filter(v => {
          const hay = `${v.sku} ${v.label} ${v.item_name} ${v.category_path} ${v.supplier || ''} ${v.location || ''} ${JSON.stringify(v.specs)}`.toLowerCase();
          return hay.includes(q);
        });
      }

      return sendJson(res, 200, { categories, items, variants });
    }

    // 5. Quick Add / Custom Spec (adds new item + variant OR variant under existing item)
    if (method === 'POST' && pathname === '/api/inventory/quick-add') {
      const body = await readJsonBody(req);
      const specs = cleanSpecs(body.specs);
      const qtyOnHand = Math.max(0, Number(body.qty_on_hand) || 0);
      const reorderThreshold = Math.max(0, Number(body.reorder_threshold) || 0);
      const unitCost = Math.max(0, Number(body.unit_cost) || 0);
      const actorRole = String(body.actor_role || 'Storekeeper');
      const actorName = String(body.actor_name || actorRole);

      let itemId = body.item_id ? Number(body.item_id) : null;
      let itemName = '';
      if (itemId) {
        const existingItem = db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(itemId);
        if (!existingItem) return sendError(res, 400, 'Selected item not found.');
        itemName = existingItem.name;
      } else {
        const categoryId = Number(body.category_id);
        itemName = String(body.item_name || '').trim();
        if (!categoryId || !itemName) {
          return sendError(res, 400, 'Please pick a category and enter an item name (or choose an existing item).');
        }
        const cat = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
        if (!cat) return sendError(res, 400, 'Category not found.');
        const resItem = db.prepare(`
          INSERT INTO inventory_items (category_id, name, item_code, unit, supplier, location, notes)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          categoryId,
          itemName,
          String(body.item_code || '').trim(),
          String(body.unit || 'pcs').trim() || 'pcs',
          String(body.supplier || '').trim(),
          String(body.location || '').trim(),
          String(body.notes || '').trim()
        );
        itemId = Number(resItem.lastInsertRowid);
      }

      const label = String(body.label || '').trim() || buildLabelFromSpecs(itemName, specs);
      let sku = String(body.sku || '').trim().toUpperCase();
      if (!sku) sku = generateUniqueSku(db, itemName, label);
      if (db.prepare('SELECT 1 FROM item_variants WHERE sku = ?').get(sku)) {
        return sendError(res, 400, `SKU "${sku}" already exists. Leave SKU blank to auto-generate or pick another.`);
      }

      db.exec('BEGIN');
      try {
        const ins = db.prepare(`
          INSERT INTO item_variants (item_id, sku, label, specs_json, qty_on_hand, reorder_threshold, unit_cost, needs_reorder_flag)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(itemId, sku, label, JSON.stringify(specs), qtyOnHand, reorderThreshold, unitCost, body.needs_reorder_flag ? 1 : 0);

        const variantId = Number(ins.lastInsertRowid);
        if (qtyOnHand > 0) {
          db.prepare(`
            INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_no, note, actor_role, actor_name)
            VALUES (?, 'IN', ?, 'OPENING', 'Opening stock added via Quick Add', ?, ?)
          `).run(variantId, qtyOnHand, actorRole, actorName);
        }
        db.exec('COMMIT');

        const created = buildEnrichedVariants(db).find(v => v.id === variantId);
        return sendJson(res, 201, { variant: created });
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }

    // 6. Stock movement (IN / OUT / ADJUST)
    const moveMatch = pathname.match(/^\/api\/inventory\/variants\/(\d+)\/move$/);
    if (method === 'POST' && moveMatch) {
      const variantId = Number(moveMatch[1]);
      const body = await readJsonBody(req);
      const movementType = String(body.movement_type || 'IN').toUpperCase();
      const quantity = Number(body.quantity);
      if (!['IN', 'OUT', 'ADJUST'].includes(movementType)) {
        return sendError(res, 400, 'Movement type must be IN, OUT, or ADJUST.');
      }
      if (!Number.isFinite(quantity) || (movementType !== 'ADJUST' && quantity <= 0) || (movementType === 'ADJUST' && quantity < 0)) {
        return sendError(res, 400, 'Enter a valid quantity.');
      }

      const variant = db.prepare('SELECT * FROM item_variants WHERE id = ?').get(variantId);
      if (!variant) return sendError(res, 404, 'Variant not found.');

      let newQty = Number(variant.qty_on_hand);
      if (movementType === 'IN') newQty = Math.round((newQty + quantity) * 100) / 100;
      else if (movementType === 'OUT') {
        if (quantity > newQty) return sendError(res, 400, `Cannot issue ${quantity}. Only ${newQty} in stock.`);
        newQty = Math.round((newQty - quantity) * 100) / 100;
      } else {
        newQty = Math.round(quantity * 100) / 100;
      }

      const clearOrdered = movementType === 'IN' && Number(variant.ordered_qty) > 0;
      const newOrderedQty = clearOrdered ? Math.max(0, Number(variant.ordered_qty) - quantity) : Number(variant.ordered_qty);
      const clearFlag = movementType === 'IN' && newQty > Number(variant.reorder_threshold);

      db.exec('BEGIN');
      try {
        db.prepare(`
          UPDATE item_variants
          SET qty_on_hand = ?,
              ordered_qty = ?,
              ordered_at = CASE WHEN ? = 0 THEN NULL ELSE ordered_at END,
              needs_reorder_flag = CASE WHEN ? = 1 THEN 0 ELSE needs_reorder_flag END,
              updated_at = datetime('now')
          WHERE id = ?
        `).run(newQty, newOrderedQty, newOrderedQty, clearFlag ? 1 : 0, variantId);

        db.prepare(`
          INSERT INTO stock_movements (variant_id, movement_type, quantity, reference_no, note, actor_role, actor_name)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          variantId,
          movementType,
          quantity,
          String(body.reference_no || '').trim(),
          String(body.note || '').trim(),
          String(body.actor_role || 'Storekeeper'),
          String(body.actor_name || body.actor_role || 'Storekeeper')
        );
        if (movementType === 'IN') {
          const itemSupplier = db.prepare('SELECT supplier FROM inventory_items WHERE id = ?').get(variant.item_id).supplier;
          const rate = Number(body.rate) > 0 ? Number(body.rate) : null;
          const date = /^\d{4}-\d{2}-\d{2}$/.test(body.received_on || '') ? body.received_on : isoDateOffset(0);
          db.prepare('UPDATE stock_movements SET supplier = ?, rate = ?, received_on = ? WHERE id = last_insert_rowid()')
            .run(String(body.supplier || '').trim() || itemSupplier, rate, date);
          if (rate) db.prepare('UPDATE item_variants SET unit_cost = ? WHERE id = ?').run(rate, variantId);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const updated = buildEnrichedVariants(db).find(v => v.id === variantId);
      return sendJson(res, 200, { variant: updated });
    }

    // 7. Update variant (threshold, cost, specs, needs_reorder_flag)
    const patchVarMatch = pathname.match(/^\/api\/inventory\/variants\/(\d+)$/);
    if (method === 'PATCH' && patchVarMatch) {
      const variantId = Number(patchVarMatch[1]);
      const variant = db.prepare('SELECT * FROM item_variants WHERE id = ?').get(variantId);
      if (!variant) return sendError(res, 404, 'Variant not found.');
      const body = await readJsonBody(req);

      const label = body.label !== undefined ? String(body.label).trim() || variant.label : variant.label;
      const specsJson = body.specs !== undefined ? JSON.stringify(cleanSpecs(body.specs)) : variant.specs_json;
      const threshold = body.reorder_threshold !== undefined ? Math.max(0, Number(body.reorder_threshold) || 0) : variant.reorder_threshold;
      const unitCost = body.unit_cost !== undefined ? Math.max(0, Number(body.unit_cost) || 0) : variant.unit_cost;
      const flag = body.needs_reorder_flag !== undefined ? (body.needs_reorder_flag ? 1 : 0) : variant.needs_reorder_flag;

      db.prepare(`
        UPDATE item_variants
        SET label = ?, specs_json = ?, reorder_threshold = ?, unit_cost = ?, needs_reorder_flag = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(label, specsJson, threshold, unitCost, flag, variantId);

      const updated = buildEnrichedVariants(db).find(v => v.id === variantId);
      return sendJson(res, 200, { variant: updated });
    }

    if (method === 'GET' && pathname === '/api/received') {
      return sendJson(res, 200, { rows: getReceived(db, searchParams) });
    }

    if (method === 'GET' && pathname === '/api/received/export') {
      // A leading = + - @ would be run as a formula by Excel
      const safe = v => (typeof v === 'string' && /^[=+\-@]/.test(v) ? `'${v}` : v);
      const csv = toCsv(
        ['Date', 'Material', 'Size / Spec', 'Code', 'Category', 'Supplier', 'Quantity', 'Unit', 'Rate', 'Amount', 'Bill / GRN No', 'Received By', 'Note'],
        getReceived(db, searchParams).map(r => [r.date, r.item_name, r.variant_label, r.sku, r.category, r.supplier, r.quantity, r.unit,
          r.rate ?? '', r.rate ? Math.round(r.rate * r.quantity * 100) / 100 : '', r.reference_no, r.actor_name, r.note].map(safe))
      );
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="stock-received.csv"' });
      return res.end('\ufeff' + csv);
    }

    // 8. Movements ledger
    if (method === 'GET' && pathname === '/api/movements') {
      const limit = Math.min(200, Number(searchParams.get('limit')) || 60);
      const rows = db.prepare(`
        SELECT sm.*, v.sku, v.label AS variant_label, i.name AS item_name, i.unit
        FROM stock_movements sm
        JOIN item_variants v ON v.id = sm.variant_id
        JOIN inventory_items i ON i.id = v.item_id
        ORDER BY sm.id DESC
        LIMIT ?
      `).all(limit);
      return sendJson(res, 200, { movements: rows });
    }

    // 9. Machines & employee progress
    if (method === 'GET' && pathname === '/api/machines') {
      const machines = db.prepare(`
        SELECT m.*,
               COALESCE(e.name, NULLIF(m.employee_text, '')) AS employee_name, e.role_title AS employee_role,
               COALESCE(wo.order_no, NULLIF(m.order_text, '')) AS order_no, wo.customer_name, wo.product_type, wo.product_spec, wo.due_date, wo.priority
        FROM machines m
        LEFT JOIN employees e ON e.id = m.employee_id
        LEFT JOIN work_orders wo ON wo.id = m.order_id
      `).all();

      machines.sort((a, b) => {
        const ga = MACHINE_GROUP_ORDER.indexOf(a.group_name);
        const gb = MACHINE_GROUP_ORDER.indexOf(b.group_name);
        return (ga === -1 ? 99 : ga) - (gb === -1 ? 99 : gb) || a.id - b.id;
      });

      const recentLogs = db.prepare(`
        SELECT pl.*, m.display_name AS machine_name, m.code AS machine_code, wo.order_no
        FROM progress_logs pl
        JOIN machines m ON m.id = pl.machine_id
        LEFT JOIN work_orders wo ON wo.id = pl.order_id
        ORDER BY pl.id DESC
        LIMIT 20
      `).all();

      const employees = db.prepare('SELECT * FROM employees WHERE active = 1 ORDER BY name ASC').all();
      const orders = db.prepare(`
        SELECT * FROM work_orders WHERE status IN ('Planned', 'In Progress', 'Delayed') ORDER BY due_date ASC
      `).all();

      return sendJson(res, 200, {
        machines,
        groups: MACHINE_GROUP_ORDER,
        delayReasons: DELAY_REASONS,
        employees,
        activeOrders: orders,
        recentLogs
      });
    }

    const renameMatch = pathname.match(/^\/api\/machines\/(\d+)$/);
    if (method === 'PATCH' && renameMatch) {
      const id = Number(renameMatch[1]);
      if (!db.prepare('SELECT 1 FROM machines WHERE id = ?').get(id)) return sendError(res, 404, 'Machine station not found.');
      const name = String((await readJsonBody(req)).display_name || '').trim().slice(0, 40);
      if (!name) return sendError(res, 400, 'Enter a machine name.');
      if (db.prepare('SELECT 1 FROM machines WHERE lower(display_name) = lower(?) AND id <> ?').get(name, id)) {
        return sendError(res, 400, 'Another machine already has this name.');
      }
      db.prepare('UPDATE machines SET display_name = ? WHERE id = ?').run(name, id);
      return sendJson(res, 200, { ok: true });
    }

    const progMatch = pathname.match(/^\/api\/machines\/(\d+)\/progress$/);
    if (method === 'POST' && progMatch) {
      const machineId = Number(progMatch[1]);
      const machine = db.prepare('SELECT * FROM machines WHERE id = ?').get(machineId);
      if (!machine) return sendError(res, 404, 'Machine station not found.');

      const body = await readJsonBody(req);
      const status = String(body.status || machine.status);
      const validStatuses = ['Idle', 'Running', 'Delayed', 'Completed', 'Maintenance'];
      if (!validStatuses.includes(status)) return sendError(res, 400, 'Invalid status.');

      // With a piece count, the percentage is worked out from it
      let piecesTotal = machine.pieces_total;
      let piecesDone = machine.pieces_done;
      let rawPct = body.progress_pct ?? machine.progress_pct;
      if (body.pieces_total !== undefined) {
        piecesTotal = Number(body.pieces_total);
        piecesDone = status === 'Completed' ? piecesTotal : Number(body.pieces_done);
        if (!Number.isInteger(piecesTotal) || piecesTotal < 1 || !Number.isInteger(piecesDone) || piecesDone < 0 || piecesDone > piecesTotal) {
          return sendError(res, 400, 'Pieces done must be a whole number, not more than the total.');
        }
        if (piecesTotal > 1) rawPct = piecesDone / piecesTotal * 100;
      }
      if (status === 'Idle') { piecesTotal = null; piecesDone = null; }
      const progressPct = Math.max(0, Math.min(100, Math.round(Number(rawPct) || 0)));
      const delayReason = String(body.delay_reason || '').trim();
      const delayNotes = String(body.delay_notes || '').trim();

      if (status === 'Delayed' && !delayReason) {
        return sendError(res, 400, 'Please select a Delay Reason when marking a machine as Delayed.');
      }

      // Typed values: link a matching record, otherwise keep the text on the machine only
      let employeeText = machine.employee_text;
      let orderText = machine.order_text;
      if (body.order_no !== undefined) {
        const orderNo = String(body.order_no).trim();
        const found = orderNo && db.prepare('SELECT id, status FROM work_orders WHERE lower(order_no) = lower(?)').get(orderNo);
        if (found && found.id !== machine.order_id && ['Ready to Dispatch', 'Dispatched'].includes(found.status)) {
          return sendError(res, 400, `Order ${orderNo} is already ${found.status}.`);
        }
        body.order_id = found ? found.id : '';
        orderText = found ? '' : orderNo;
      }
      if (body.employee_name !== undefined) {
        const name = String(body.employee_name).trim();
        const found = name && db.prepare('SELECT id FROM employees WHERE lower(name) = lower(?)').get(name);
        body.employee_id = found ? found.id : '';
        employeeText = found ? '' : name;
      }
      if (status === 'Idle') { orderText = ''; }

      const employeeId = body.employee_id === '' || body.employee_id === null
        ? null
        : (body.employee_id !== undefined ? Number(body.employee_id) : machine.employee_id);
      const orderId = body.order_id === '' || body.order_id === null
        ? null
        : (body.order_id !== undefined ? Number(body.order_id) : machine.order_id);
      const currentTask = body.current_task !== undefined ? String(body.current_task).trim() : machine.current_task;
      const targetDate = body.target_date !== undefined ? (body.target_date || null) : machine.target_date;
      const loggedBy = String(body.actor_name || body.actor_role || 'Supervisor');

      const emp = employeeId ? db.prepare('SELECT name FROM employees WHERE id = ?').get(employeeId) : null;

      db.exec('BEGIN');
      try {
        db.prepare(`
          UPDATE machines
          SET order_id = ?, employee_id = ?, current_task = ?, progress_pct = ?,
              status = ?, delay_reason = ?, delay_notes = ?, target_date = ?, pieces_done = ?, pieces_total = ?, employee_text = ?, order_text = ?, updated_at = datetime('now')
          WHERE id = ?
        `).run(
          status === 'Idle' ? null : orderId,
          employeeId,
          status === 'Idle' ? '' : currentTask,
          status === 'Idle' ? 0 : (status === 'Completed' ? 100 : progressPct),
          status,
          status === 'Delayed' || status === 'Maintenance' ? delayReason : '',
          status === 'Delayed' || status === 'Maintenance' ? delayNotes : '',
          targetDate,
          piecesTotal > 1 ? piecesDone : null,
          piecesTotal > 1 ? piecesTotal : null,
          employeeText || '',
          orderText || '',
          machineId
        );

        db.prepare(`
          INSERT INTO progress_logs (machine_id, order_id, employee_name, progress_pct, status, delay_reason, notes, logged_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          machineId,
          orderId,
          emp ? emp.name : (employeeText || ''),
          status === 'Completed' ? 100 : progressPct,
          status,
          delayReason,
          delayNotes || String(body.note || '').trim(),
          loggedBy
        );

        // Keep Order Tracking in step with the machine's progress
        if (orderId && status !== 'Idle') {
          db.prepare(`
            UPDATE order_steps SET done_pct = ?
            WHERE id = (SELECT id FROM order_steps WHERE order_id = ? AND machine_id = ? AND done_pct < 100 ORDER BY seq LIMIT 1)
          `).run(status === 'Completed' ? 100 : progressPct, orderId, machineId);
        }

        // Optionally reflect status on linked order
        if (orderId) {
          if (status === 'Delayed') {
            db.prepare(`UPDATE work_orders SET status = 'Delayed' WHERE id = ? AND status NOT IN ('Ready to Dispatch', 'Dispatched')`).run(orderId);
          } else if (body.mark_order_ready) {
            db.prepare(`UPDATE work_orders SET status = 'Ready to Dispatch', ready_at = datetime('now'), qc_notes = COALESCE(NULLIF(?, ''), qc_notes) WHERE id = ?`).run(delayNotes || 'Completed on shop floor', orderId);
          } else if (status === 'Running') {
            const otherDelayed = db.prepare(`SELECT COUNT(*) AS c FROM machines WHERE order_id = ? AND status = 'Delayed'`).get(orderId).c;
            if (otherDelayed === 0) {
              db.prepare(`UPDATE work_orders SET status = 'In Progress' WHERE id = ? AND status = 'Delayed'`).run(orderId);
            }
          }
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      const updated = db.prepare(`
        SELECT m.*, COALESCE(e.name, NULLIF(m.employee_text, '')) AS employee_name, COALESCE(wo.order_no, NULLIF(m.order_text, '')) AS order_no, wo.customer_name, wo.product_type, wo.product_spec
        FROM machines m
        LEFT JOIN employees e ON e.id = m.employee_id
        LEFT JOIN work_orders wo ON wo.id = m.order_id
        WHERE m.id = ?
      `).get(machineId);
      return sendJson(res, 200, { machine: updated });
    }

    // Order tracking: machine-by-machine steps of each active order
    if (method === 'GET' && pathname === '/api/order-tracking') {
      const orders = db.prepare(`SELECT * FROM work_orders WHERE status IN ('Planned', 'In Progress', 'Delayed') ORDER BY due_date ASC`).all();
      const stepsOf = db.prepare(`
        SELECT s.machine_id, s.est_hours, s.done_pct, m.display_name AS machine_name,
               CASE WHEN m.order_id = s.order_id THEN m.status END AS machine_status,
               CASE WHEN m.order_id = s.order_id THEN m.delay_reason END AS delay_reason
        FROM order_steps s JOIN machines m ON m.id = s.machine_id
        WHERE s.order_id = ? ORDER BY s.seq
      `);
      return sendJson(res, 200, {
        orders: orders.map(o => ({ ...o, steps: stepsOf.all(o.id) })),
        machines: db.prepare('SELECT id, display_name FROM machines ORDER BY id').all()
      });
    }

    const stepsMatch = pathname.match(/^\/api\/order-tracking\/(\d+)$/);
    if (method === 'POST' && stepsMatch) {
      const orderId = Number(stepsMatch[1]);
      if (!db.prepare('SELECT 1 FROM work_orders WHERE id = ?').get(orderId)) return sendError(res, 404, 'Order not found.');
      const body = await readJsonBody(req);
      const steps = Array.isArray(body.steps) ? body.steps : [];
      for (const s of steps) {
        if (!db.prepare('SELECT 1 FROM machines WHERE id = ?').get(Number(s.machine_id))) return sendError(res, 400, 'Choose a machine for every step.');
        if (!(Number(s.est_hours) > 0)) return sendError(res, 400, 'Hours must be more than 0 for every step.');
      }
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM order_steps WHERE order_id = ?').run(orderId);
        const ins = db.prepare('INSERT INTO order_steps (order_id, seq, machine_id, est_hours, done_pct) VALUES (?, ?, ?, ?, ?)');
        steps.forEach((s, i) => ins.run(orderId, i + 1, Number(s.machine_id), Number(s.est_hours), Math.max(0, Math.min(100, Math.round(Number(s.done_pct) || 0)))));
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return sendJson(res, 200, { ok: true });
    }

    // 10. Ready to Dispatch
    if (method === 'GET' && pathname === '/api/dispatch') {
      const ready = db.prepare(`
        SELECT * FROM work_orders WHERE status = 'Ready to Dispatch' ORDER BY due_date ASC, ready_at ASC
      `).all();
      const dispatched = db.prepare(`
        SELECT * FROM work_orders WHERE status = 'Dispatched' ORDER BY dispatched_at DESC LIMIT 30
      `).all();
      const activeOrders = db.prepare(`
        SELECT * FROM work_orders WHERE status IN ('Planned', 'In Progress', 'Delayed') ORDER BY due_date ASC
      `).all();
      return sendJson(res, 200, { ready, dispatched, activeOrders });
    }

    if (method === 'POST' && pathname === '/api/dispatch') {
      const body = await readJsonBody(req);
      if (body.order_id) {
        const order = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(Number(body.order_id));
        if (!order) return sendError(res, 404, 'Work order not found.');
        db.prepare(`
          UPDATE work_orders SET status = 'Ready to Dispatch', ready_at = datetime('now'), qc_notes = ?
          WHERE id = ?
        `).run(String(body.qc_notes || order.qc_notes || 'Passed QC check').trim(), order.id);
        return sendJson(res, 200, { order: db.prepare('SELECT * FROM work_orders WHERE id = ?').get(order.id) });
      }

      const customer = String(body.customer_name || '').trim();
      const spec = String(body.product_spec || '').trim();
      const productType = ['Powerpack', 'Cylinder', 'Manifold', 'Spare/Other'].includes(body.product_type)
        ? body.product_type
        : 'Powerpack';
      if (!customer || !spec) return sendError(res, 400, 'Customer name and product spec are required.');
      const orderNo = String(body.order_no || '').trim() || `PW-${new Date().getFullYear()}-${Math.floor(300 + Math.random() * 699)}`;
      if (db.prepare('SELECT 1 FROM work_orders WHERE order_no = ?').get(orderNo)) {
        return sendError(res, 400, `Order number ${orderNo} already exists.`);
      }
      const ins = db.prepare(`
        INSERT INTO work_orders (order_no, customer_name, product_type, product_spec, quantity, due_date, priority, status, qc_notes, ready_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'Ready to Dispatch', ?, datetime('now'))
      `).run(
        orderNo,
        customer,
        productType,
        spec,
        Math.max(1, Number(body.quantity) || 1),
        String(body.due_date || isoDateOffset(0)),
        String(body.priority || 'Normal'),
        String(body.qc_notes || 'Ready after pressure test').trim()
      );
      return sendJson(res, 201, { order: db.prepare('SELECT * FROM work_orders WHERE id = ?').get(ins.lastInsertRowid) });
    }

    const dispatchConfirmMatch = pathname.match(/^\/api\/dispatch\/(\d+)\/confirm$/);
    if (method === 'POST' && dispatchConfirmMatch) {
      const id = Number(dispatchConfirmMatch[1]);
      const order = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
      if (!order) return sendError(res, 404, 'Order not found.');
      const body = await readJsonBody(req);
      const ref = String(body.dispatch_ref || '').trim() || `DC-${Math.floor(9000 + Math.random() * 999)}`;
      const qcNotes = String(body.qc_notes || order.qc_notes || '').trim();
      db.prepare(`
        UPDATE work_orders
        SET status = 'Dispatched', dispatched_at = datetime('now'), dispatch_ref = ?, qc_notes = ?
        WHERE id = ?
      `).run(ref, qcNotes, id);
      return sendJson(res, 200, { order: db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id) });
    }

    // 11. Reorder Alerts & CSV Export
    if (method === 'GET' && pathname === '/api/reorders') {
      const alerts = buildEnrichedVariants(db)
        .filter(v => v.status !== 'In Stock')
        .sort((a, b) => {
          const rank = { 'Out of Stock': 0, 'Critical': 1, 'Low Stock': 2 };
          return (rank[a.status] ?? 9) - (rank[b.status] ?? 9) || a.net_available - b.net_available;
        });
      const estimatedSpend = alerts.reduce((sum, v) => sum + (v.suggested_order_qty * Number(v.unit_cost || 0)), 0);
      return sendJson(res, 200, { alerts, estimatedSpend });
    }

    if (method === 'GET' && pathname === '/api/reorders/export') {
      const alerts = buildEnrichedVariants(db).filter(v => v.status !== 'In Stock');
      const headers = ['SKU', 'Category', 'Item', 'Spec / Variant', 'Status', 'On Hand', 'Unit', 'Reorder Level', 'Upcoming Demand', 'Suggested Order Qty', 'Already Ordered Qty', 'Est. Unit Cost (INR)', 'Supplier', 'Reason'];
      const rows = alerts.map(v => [
        v.sku, v.category_path, v.item_name, v.label, v.status,
        v.qty_on_hand, v.unit, v.reorder_threshold, v.upcoming_demand,
        v.suggested_order_qty, v.ordered_qty || 0, v.unit_cost, v.supplier,
        v.alert_reasons.join('; ')
      ]);
      const csv = toCsv(headers, rows);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="panwell-reorder-list-${isoDateOffset(0)}.csv"`
      });
      return res.end(csv);
    }

    const markOrderedMatch = pathname.match(/^\/api\/reorders\/(\d+)\/mark-ordered$/);
    if (method === 'POST' && markOrderedMatch) {
      const id = Number(markOrderedMatch[1]);
      const variant = db.prepare('SELECT * FROM item_variants WHERE id = ?').get(id);
      if (!variant) return sendError(res, 404, 'Variant not found.');
      const body = await readJsonBody(req);
      const qty = Math.max(0, Number(body.ordered_qty) || 0);
      db.prepare(`
        UPDATE item_variants
        SET ordered_qty = ?, ordered_at = CASE WHEN ? > 0 THEN datetime('now') ELSE NULL END, updated_at = datetime('now')
        WHERE id = ?
      `).run(qty, qty, id);
      return sendJson(res, 200, { variant: buildEnrichedVariants(db).find(v => v.id === id) });
    }

    // 12. Work Orders
    if (method === 'GET' && pathname === '/api/orders') {
      const orders = db.prepare('SELECT * FROM work_orders ORDER BY CASE status WHEN \'Delayed\' THEN 0 WHEN \'In Progress\' THEN 1 WHEN \'Planned\' THEN 2 WHEN \'Ready to Dispatch\' THEN 3 ELSE 4 END, due_date ASC').all();
      return sendJson(res, 200, { orders });
    }

    if (method === 'POST' && pathname === '/api/orders') {
      const body = await readJsonBody(req);
      const customer = String(body.customer_name || '').trim();
      const spec = String(body.product_spec || '').trim();
      if (!customer || !spec) return sendError(res, 400, 'Customer name and product spec are required.');
      const orderNo = String(body.order_no || '').trim() || `PW-${new Date().getFullYear()}-${Math.floor(210 + Math.random() * 780)}`;
      const ins = db.prepare(`
        INSERT INTO work_orders (order_no, customer_name, product_type, product_spec, quantity, due_date, priority, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'In Progress')
      `).run(
        orderNo,
        customer,
        ['Powerpack', 'Cylinder', 'Manifold', 'Spare/Other'].includes(body.product_type) ? body.product_type : 'Powerpack',
        spec,
        Math.max(1, Number(body.quantity) || 1),
        String(body.due_date || isoDateOffset(7)),
        String(body.priority || 'Normal')
      );
      return sendJson(res, 201, { order: db.prepare('SELECT * FROM work_orders WHERE id = ?').get(ins.lastInsertRowid) });
    }

    return sendError(res, 404, `Unknown API endpoint: ${method} ${pathname}`);
  } catch (err) {
    console.error('[API Error]', method, pathname, err);
    return sendError(res, 500, err.message || 'Internal server error');
  }
}

module.exports = { handleApi, DELAY_REASONS };
