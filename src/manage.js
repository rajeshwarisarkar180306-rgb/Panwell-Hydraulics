'use strict';

// Editing and deleting records, materials per order, user accounts and backup.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { getDb } = require('./db');
const { sendJson, sendError, readJsonBody } = require('./utils');
const auth = require('./auth');

class Refused extends Error {}
const refuse = message => { throw new Refused(message); };

function inTransaction(db, work) {
  db.exec('BEGIN');
  try {
    work();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function orders(db, method, id, sub, body) {
  if (method === 'GET' && !id) {
    const materials = db.prepare('SELECT variant_id, qty_needed FROM assembly_requirements WHERE order_id = ?');
    return {
      orders: db.prepare("SELECT * FROM work_orders ORDER BY status = 'Dispatched', due_date").all()
        .map(o => ({ ...o, materials: materials.all(o.id) })),
      variants: db.prepare(`SELECT v.id, i.name || ' — ' || v.label AS name, i.unit, v.qty_on_hand
        FROM item_variants v JOIN inventory_items i ON i.id = v.item_id ORDER BY name`).all()
    };
  }
  const order = db.prepare('SELECT * FROM work_orders WHERE id = ?').get(id);
  if (!order) refuse('Order not found.');

  if (method === 'PATCH') {
    const customer = String(body.customer_name || '').trim();
    const spec = String(body.product_spec || '').trim();
    const quantity = Number(body.quantity);
    if (!customer || !spec) refuse('Customer name and product are required.');
    if (!Number.isInteger(quantity) || quantity < 1) refuse('Quantity must be 1 or more.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.due_date || '')) refuse('Choose a due date.');
    const priority = ['Normal', 'High', 'Urgent'].includes(body.priority) ? body.priority : order.priority;
    db.prepare('UPDATE work_orders SET customer_name = ?, product_spec = ?, quantity = ?, due_date = ?, priority = ? WHERE id = ?')
      .run(customer, spec, quantity, body.due_date, priority, id);
    return { ok: true };
  }

  if (method === 'POST' && sub === 'materials') {
    const totals = new Map();
    for (const m of Array.isArray(body.materials) ? body.materials : []) {
      const variantId = Number(m.variant_id);
      const qty = Number(m.qty_needed);
      if (!db.prepare('SELECT 1 FROM item_variants WHERE id = ?').get(variantId)) refuse('Choose a material in every row.');
      if (!(qty > 0)) refuse('Quantity must be more than 0.');
      totals.set(variantId, (totals.get(variantId) || 0) + qty);
    }
    inTransaction(db, () => {
      db.prepare('DELETE FROM assembly_requirements WHERE order_id = ?').run(id);
      const insert = db.prepare('INSERT INTO assembly_requirements (order_id, variant_id, qty_needed) VALUES (?, ?, ?)');
      totals.forEach((qty, variantId) => insert.run(id, variantId, qty));
    });
    return { ok: true };
  }

  if (method === 'DELETE') {
    inTransaction(db, () => {
      db.prepare(`UPDATE machines SET order_id = NULL, current_task = '', progress_pct = 0, status = 'Idle',
        delay_reason = '', delay_notes = '', target_date = NULL, pieces_done = NULL, pieces_total = NULL WHERE order_id = ?`).run(id);
      db.prepare('DELETE FROM work_orders WHERE id = ?').run(id);
    });
    return { ok: true };
  }
  refuse('Not supported.');
}

function items(db, method, id, body) {
  const variant = db.prepare(`SELECT v.*, i.name AS item_name, i.supplier, i.location FROM item_variants v
    JOIN inventory_items i ON i.id = v.item_id WHERE v.id = ?`).get(id);
  if (!variant) refuse('Item not found.');

  if (method === 'PATCH') {
    const name = String(body.item_name || '').trim();
    const label = String(body.label || '').trim();
    if (!name || !label) refuse('Name and size are required.');
    inTransaction(db, () => {
      db.prepare('UPDATE inventory_items SET name = ?, supplier = ?, location = ? WHERE id = ?')
        .run(name, String(body.supplier || '').trim(), String(body.location || '').trim(), variant.item_id);
      db.prepare("UPDATE item_variants SET label = ?, updated_at = datetime('now') WHERE id = ?").run(label, id);
    });
    return { ok: true };
  }

  if (method === 'DELETE') {
    if (db.prepare('SELECT 1 FROM stock_movements WHERE variant_id = ?').get(id)) {
      refuse('This item has stock entries. Delete them first (Stock > Movement History).');
    }
    if (db.prepare('SELECT 1 FROM assembly_requirements WHERE variant_id = ?').get(id)) {
      refuse('An order lists this material. Remove it from that order first.');
    }
    inTransaction(db, () => {
      db.prepare('DELETE FROM item_variants WHERE id = ?').run(id);
      db.prepare('DELETE FROM inventory_items WHERE id = ? AND NOT EXISTS (SELECT 1 FROM item_variants WHERE item_id = ?)')
        .run(variant.item_id, variant.item_id);
    });
    return { ok: true };
  }
  refuse('Not supported.');
}

function deleteMovement(db, id) {
  const entry = db.prepare('SELECT * FROM stock_movements WHERE id = ?').get(id);
  if (!entry) refuse('Entry not found.');
  if (entry.movement_type === 'ADJUST') refuse('A stock count cannot be deleted. Use "Set Exact Qty" to correct it.');
  const stock = db.prepare('SELECT qty_on_hand FROM item_variants WHERE id = ?').get(entry.variant_id).qty_on_hand;
  const next = Math.round((stock + (entry.movement_type === 'IN' ? -entry.quantity : entry.quantity)) * 100) / 100;
  if (next < 0) refuse('Some of this stock is already issued. Delete that issue entry first.');
  inTransaction(db, () => {
    db.prepare("UPDATE item_variants SET qty_on_hand = ?, updated_at = datetime('now') WHERE id = ?").run(next, entry.variant_id);
    db.prepare('DELETE FROM stock_movements WHERE id = ?').run(id);
  });
  return { ok: true };
}

function users(db, method, id, body, me) {
  if (method === 'GET') {
    return { users: db.prepare('SELECT id, username, name, role, active FROM users ORDER BY active DESC, name').all() };
  }
  if (method === 'POST' && !id) {
    const problem = auth.checkAccount(body);
    if (problem) refuse(problem);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(body.username)) refuse('This email ID already has an account.');
    auth.createUser(db, body);
    return { ok: true };
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!user) refuse('User not found.');
  if (method === 'DELETE') {
    if (user.active !== 2) refuse('Only a waiting request can be removed. Block the account instead.');
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    return { ok: true };
  }
  if (method !== 'PATCH') refuse('Not supported.');
  const name = String(body.name || '').trim() || user.name;
  const role = ['Owner', 'Supervisor', 'Storekeeper'].includes(body.role) ? body.role : user.role;
  const active = body.active === undefined ? user.active : (body.active ? 1 : 0);
  const password = String(body.password || '');
  if (password && password.length < 8) refuse('Password must be at least 8 characters.');
  const owners = db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'Owner' AND active = 1 AND id <> ?").get(id).c;
  if ((role !== 'Owner' || !active) && owners === 0) refuse('At least one active Owner is needed.');
  db.prepare('UPDATE users SET name = ?, role = ?, active = ? WHERE id = ?').run(name, role, active, id);
  if (password) {
    const salt = crypto.randomBytes(16).toString('hex');
    db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').run(auth.hashPassword(password, salt), salt, id);
  }
  if (password || !active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  return { ok: true, signedOut: Boolean(password && id === me.id) };
}

function backup(db, res) {
  const file = path.join(os.tmpdir(), `panwell-${crypto.randomBytes(8).toString('hex')}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const data = fs.readFileSync(file);
  fs.unlinkSync(file);
  const today = new Date().toLocaleDateString('en-CA');
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Content-Disposition': `attachment; filename="panwell-backup-${today}.db"`,
    'Content-Length': data.length
  });
  res.end(data);
}

// Returns true if the request was for one of these endpoints
async function handleManage(req, res, pathname) {
  const match = /^\/api\/(?:manage\/(orders|items|movements)|(users)|(backup))(?:\/(\d+))?(?:\/(materials))?$/.exec(pathname);
  if (!match) return false;
  const [, managed, usersPath, backupPath, rawId, sub] = match;
  const db = getDb();
  const id = rawId ? Number(rawId) : null;
  try {
    if (backupPath) {
      backup(db, res);
      return true;
    }
    const body = ['POST', 'PATCH'].includes(req.method) ? await readJsonBody(req) : {};
    let result;
    if (usersPath) result = users(db, req.method, id, body, req.user);
    else if (managed === 'orders') result = orders(db, req.method, id, sub, body);
    else if (managed === 'items') result = items(db, req.method, id, body);
    else if (req.method === 'DELETE' && id) result = deleteMovement(db, id);
    else refuse('Not supported.');
    sendJson(res, 200, result);
  } catch (err) {
    if (!(err instanceof Refused)) console.error('[Manage Error]', req.method, pathname, err);
    sendError(res, err instanceof Refused ? 400 : 500, err.message);
  }
  return true;
}

module.exports = { handleManage };
