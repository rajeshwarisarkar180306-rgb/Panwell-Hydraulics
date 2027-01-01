'use strict';

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function sendError(res, statusCode, message) {
  sendJson(res, statusCode, { error: message });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        const body = JSON.parse(raw);
        // Record who is signed in, not what the browser claims
        if (req.user) Object.assign(body, { actor_role: req.user.role, actor_name: req.user.name });
        resolve(body);
      } catch (e) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'cat';
}

function safeJsonParse(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(headers, rows) {
  return [headers.map(csvCell).join(','), ...rows.map(r => r.map(csvCell).join(','))].join('\n');
}

function isoDateOffset(days) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function computeVariantStatus(variant, upcomingDemand = 0) {
  const qty = Number(variant.qty_on_hand) || 0;
  const threshold = Number(variant.reorder_threshold) || 0;
  const netAfterDemand = qty - upcomingDemand;
  const manualFlag = Boolean(variant.needs_reorder_flag);

  if (qty <= 0) return 'Out of Stock';
  if (manualFlag || netAfterDemand < 0 || qty <= threshold * 0.5) return 'Critical';
  if (qty <= threshold || (upcomingDemand > 0 && netAfterDemand < threshold * 0.5)) return 'Low Stock';
  return 'In Stock';
}

function cleanSpecs(specs) {
  if (!specs || typeof specs !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(specs)) {
    const key = String(k || '').trim();
    const val = String(v ?? '').trim();
    if (key && val !== '') out[key] = val;
  }
  return out;
}

function buildLabelFromSpecs(itemName, specs) {
  const vals = Object.entries(specs || {}).map(([k, v]) => {
    if (/hp/i.test(k) && !/hp/i.test(String(v))) return `${v} HP`;
    return String(v);
  });
  return vals.length ? vals.join(' · ') : itemName;
}

module.exports = {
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
};
