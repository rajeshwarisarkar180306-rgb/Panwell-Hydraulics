'use strict';

(function () {
  const API = window.PanwellAPI;

  const ROLE_META = {
    Owner: { name: 'Mr. Rajesh Deshmukh', hint: 'Full view: stock, machines, alerts & dispatch.' },
    Supervisor: { name: 'Suresh Yadav', hint: 'Focus: machines, employee progress & delays.' },
    Storekeeper: { name: 'Prakash Jadhav', hint: 'Focus: GRN stock-in, stock-out & reorders.' }
  };

  const ROUTE_META = {
    dashboard: { title: 'Owner Dashboard', subtitle: "Today's stock alerts, machine progress, orders due soon, and dispatch queue" },
    inventory: { title: 'Stock & Inventory', subtitle: 'Hierarchical categories, custom HP/tank specs, GRN stock-in & stock-out' },
    machines: { title: 'Machines & Employee Progress', subtitle: 'Work and progress on each machine' },
    orders: { title: 'Orders', subtitle: 'All customer orders and their materials' },
    users: { title: 'Users & Backup', subtitle: 'Who can sign in, and a copy of your data' },
    received: { title: 'Stock Received', subtitle: 'What arrived, when, from whom and at what rate' },
    tracking: { title: 'Order Tracking', subtitle: 'Machine-wise progress and time left for each order' },
    dispatch: { title: 'Ready to Dispatch', subtitle: 'Completed Powerpacks and Cylinders ready for customer delivery' },
    reorders: { title: 'Reorder Alerts', subtitle: 'Auto-calculated low stock, manual flags & upcoming assembly shortages' }
  };

  const state = {
    route: 'dashboard',
    role: 'Owner',
    bootstrap: { employees: [], delayReasons: [], counts: {} },
    dashboard: null,
    inv: { categories: [], items: [], variants: [], movements: [], tab: 'stock', categoryId: 'all', status: 'all', q: '' },
    machinesData: null,
    machineFilter: 'all',
    dispatchData: null,
    reordersData: null
  };

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function inr(num) {
    const n = Number(num) || 0;
    return '₹' + Math.round(n).toLocaleString('en-IN');
  }

  function fmtDate(d) {
    if (!d) return '—';
    const dt = new Date(d.length === 10 ? `${d}T00:00:00` : d.replace(' ', 'T') + (d.includes('Z') ? '' : 'Z'));
    if (isNaN(dt.getTime())) return d;
    return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  }

  function fmtDateTime(d) {
    if (!d) return '—';
    const raw = d.includes('T') ? d : d.replace(' ', 'T') + 'Z';
    const dt = new Date(raw);
    if (isNaN(dt.getTime())) return d;
    return dt.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function daysLeftText(dateStr) {
    if (!dateStr) return '';
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(`${dateStr}T00:00:00`);
    const diff = Math.round((target - today) / 86400000);
    if (diff < 0) return `${Math.abs(diff)}d overdue`;
    if (diff === 0) return 'Due today';
    if (diff === 1) return 'Due tomorrow';
    return `In ${diff}d`;
  }

  function statusBadgeClass(status) {
    if (status === 'Out of Stock' || status === 'Delayed') return 'st-red';
    if (status === 'Critical' || status === 'Low Stock' || status === 'Maintenance') return 'st-amber';
    if (status === 'In Stock' || status === 'Running' || status === 'Ready to Dispatch') return 'st-green';
    if (status === 'Completed' || status === 'Dispatched') return 'st-blue';
    return 'st-slate';
  }

  function actorPayload() {
    const info = ROLE_META[state.role] || ROLE_META.Owner;
    return { actor_role: state.role, actor_name: info.name };
  }

  function toast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type === 'error' ? 'error' : type === 'warn' ? 'warn' : ''}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  // Modal helpers
  function openModal({ title, subtitle = '', html, maxWidth = '640px' }) {
    document.getElementById('modal-title').textContent = title;
    const sub = document.getElementById('modal-subtitle');
    if (subtitle) {
      sub.textContent = subtitle;
      sub.classList.remove('hidden');
    } else {
      sub.classList.add('hidden');
    }
    document.getElementById('modal-dialog').style.maxWidth = maxWidth;
    document.getElementById('modal-body').innerHTML = html;
    document.getElementById('modal-root').classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modal-root').classList.add('hidden');
    document.getElementById('modal-body').innerHTML = '';
  }

  function showModalError(msg) {
    let box = document.getElementById('modal-error-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'modal-error-box';
      box.className = 'form-error';
      document.getElementById('modal-body').prepend(box);
    }
    box.textContent = msg;
    box.scrollIntoView({ block: 'nearest' });
  }

  function updateSidebarBadges(counts) {
    const bm = document.getElementById('badge-machines');
    const bd = document.getElementById('badge-dispatch');
    const br = document.getElementById('badge-reorders');
    if (counts) {
      bm.textContent = counts.delayedMachines || 0;
      bm.classList.toggle('hidden', !counts.delayedMachines);
      bd.textContent = counts.readyToDispatch || 0;
      bd.classList.toggle('hidden', !counts.readyToDispatch);
      br.textContent = counts.reorderAlerts || 0;
      br.classList.toggle('hidden', !counts.reorderAlerts);
    }
  }

  async function refreshBootstrap() {
    try {
      const data = await API.bootstrap();
      state.bootstrap = data;
      updateSidebarBadges(data.counts);
    } catch (err) {
      console.error('Bootstrap error:', err);
    }
  }

  function toggleSidebar(open) {
    document.getElementById('sidebar').classList.toggle('open', open);
    document.getElementById('sidebar-backdrop').classList.toggle('hidden', !open);
  }

  async function navigate(route) {
    state.route = route;
    document.body.dataset.route = route;
    toggleSidebar(false);
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.route === route);
    });
    const meta = ROUTE_META[route] || ROUTE_META.dashboard;
    document.getElementById('page-title').textContent = meta.title;
    document.getElementById('page-subtitle').textContent = meta.subtitle;
    document.getElementById('global-receive-btn').classList.toggle('hidden', route !== 'dashboard' && route !== 'inventory');
    await loadAndRenderCurrent();
  }

  async function loadAndRenderCurrent() {
    const main = document.getElementById('main-content');
    try {
      await refreshBootstrap();
      if (state.route === 'dashboard') {
        state.dashboard = await API.dashboard();
        main.innerHTML = renderDashboard();
      } else if (state.route === 'inventory') {
        const [invRes, mvRes] = await Promise.all([
          API.inventory({ categoryId: state.inv.categoryId, status: state.inv.status, q: state.inv.q }),
          API.movements()
        ]);
        state.inv.categories = invRes.categories;
        state.inv.items = invRes.items;
        state.inv.variants = invRes.variants;
        state.inv.movements = mvRes.movements;
        main.innerHTML = renderInventory();
      } else if (state.route === 'machines') {
        state.machinesData = await API.machines();
        main.innerHTML = renderMachines();
      } else if (state.route === 'orders' || state.route === 'users') {
        await window.Panwell.screens[state.route](main);
      } else if (state.route === 'received') {
        await showReceived();
      } else if (state.route === 'tracking') {
        state.tracking = await API.tracking();
        main.innerHTML = renderTracking();
      } else if (state.route === 'dispatch') {
        state.dispatchData = await API.dispatch();
        main.innerHTML = renderDispatch();
      } else if (state.route === 'reorders') {
        state.reordersData = await API.reorders();
        main.innerHTML = renderReorders();
      }
    } catch (err) {
      console.error('Load screen error:', err);
      main.innerHTML = `<div class="form-error">Could not load data: ${esc(err.message)}</div>`;
    }
  }

  // ---------- SCREEN 1: DASHBOARD ----------
  function renderDashboard() {
    const d = state.dashboard;
    const k = d.kpis;

    return `
      <section class="kpi-grid">
        <button class="kpi-card ${k.outOfStockCount > 0 ? 'kpi-red' : 'kpi-amber'}" data-action="go" data-route="reorders" type="button">
          <div class="kpi-label">Low / Critical Stock</div>
          <div class="kpi-value">${k.lowStockCount}</div>
          <div class="kpi-meta">${k.outOfStockCount} out of stock · of ${k.totalVariantsCount} total specs</div>
        </button>

        <button class="kpi-card ${k.delayedOrdersCount > 0 ? 'kpi-red' : 'kpi-amber'}" data-action="go" data-route="machines" type="button">
          <div class="kpi-label">Orders Due Soon</div>
          <div class="kpi-value">${k.ordersDueSoonCount}</div>
          <div class="kpi-meta">${k.delayedOrdersCount} delayed · due within 5 days</div>
        </button>

        <button class="kpi-card" data-action="go" data-route="machines" type="button">
          <div class="kpi-label">Active Machines</div>
          <div class="kpi-value">${k.activeMachinesCount}<span style="font-size:18px;font-weight:600;color:var(--text-muted)"> / ${k.totalMachinesCount}</span></div>
          <div class="kpi-meta">${k.delayedMachinesCount} delayed · ${k.idleMachinesCount} idle stations</div>
        </button>

        <button class="kpi-card kpi-green" data-action="go" data-route="dispatch" type="button">
          <div class="kpi-label">Ready to Dispatch</div>
          <div class="kpi-value">${k.readyOrdersCount}</div>
          <div class="kpi-split">
            <span class="status-badge st-green">${k.readyPowerpacks} Powerpack${k.readyPowerpacks === 1 ? '' : 's'}</span>
            <span class="status-badge st-blue">${k.readyCylinders} Cylinder${k.readyCylinders === 1 ? '' : 's'}</span>
          </div>
        </button>
      </section>

      <section class="grid-2">
        <!-- Delayed Machines -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Machines Behind Schedule</h2>
            </div>
            <button class="btn btn-sm btn-secondary" data-action="go" data-route="machines">All 14 Stations →</button>
          </div>
          <div class="simple-list">
            ${d.delayedMachines.length === 0 ? `<div class="empty-state">All machines are running smoothly. No active delays!</div>` :
              d.delayedMachines.slice(0, 4).map(m => `
                <div class="simple-row">
                  <div class="simple-row-main">
                    <div class="simple-row-title">${esc(m.display_name)} <span class="status-badge st-red">${esc(m.delay_reason || 'Delayed')}</span></div>
                    <div class="simple-row-sub">${esc(m.current_task || '—')} · ${esc(m.employee_name || 'Unassigned')} · ${m.progress_pct}% done</div>
                  </div>
                  <button class="btn btn-sm btn-secondary" data-action="open-progress" data-id="${m.id}">Log Progress</button>
                </div>
              `).join('')}
          </div>
        </div>

        <!-- Top Reorder Alerts -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Top Items Needing Reorder</h2>
            </div>
            <button class="btn btn-sm btn-secondary" data-action="go" data-route="reorders">Full Alert List →</button>
          </div>
          <div class="simple-list">
            ${d.reorderAlerts.length === 0 ? `<div class="empty-state">All raw materials are comfortably stocked.</div>` :
              d.reorderAlerts.slice(0, 4).map(v => `
                <div class="simple-row">
                  <div class="simple-row-main">
                    <div class="simple-row-title">${esc(v.item_name)} — ${esc(v.label)}</div>
                    <div class="simple-row-sub">
                      <span class="status-badge ${statusBadgeClass(v.status)}">${esc(v.status)}</span>
                      <strong class="tabular">${v.qty_on_hand} ${esc(v.unit)}</strong> left
                    </div>
                  </div>
                  <button class="btn btn-sm btn-secondary" data-action="open-move" data-id="${v.id}" data-type="IN">Receive</button>
                </div>
              `).join('')}
          </div>
        </div>
      </section>

      <section class="grid-2">
        <!-- Orders Due Soon -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Orders Due Soon</h2>
            </div>
          </div>
          <div class="simple-list">
            ${d.dueSoonOrders.length === 0 ? `<div class="empty-state">No urgent orders due in the next 5 days.</div>` :
              d.dueSoonOrders.map(o => `
                <div class="simple-row">
                  <div class="simple-row-main">
                    <div class="simple-row-title"><span class="mono">${esc(o.order_no)}</span> · ${esc(o.customer_name)}</div>
                    <div class="simple-row-sub">${esc(o.product_type)} — ${esc(o.product_spec)} (Qty: ${o.quantity})</div>
                  </div>
                  <div style="text-align:right;flex-shrink:0">
                    <span class="status-badge ${statusBadgeClass(o.status)}">${esc(o.status)}</span>
                    <div class="simple-row-sub tabular">${esc(daysLeftText(o.due_date))}</div>
                  </div>
                </div>
              `).join('')}
          </div>
        </div>

        <!-- Ready to Dispatch preview -->
        <div class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Ready to Dispatch Queue</h2>
            </div>
            <button class="btn btn-sm btn-secondary" data-action="go" data-route="dispatch">Manage Dispatch →</button>
          </div>
          <div class="simple-list">
            ${d.readyToDispatch.length === 0 ? `<div class="empty-state">Dispatch bay is clear right now.</div>` :
              d.readyToDispatch.map(o => `
                <div class="simple-row">
                  <div class="simple-row-main">
                    <div class="simple-row-title">${esc(o.customer_name)} · <span class="mono">${esc(o.order_no)}</span></div>
                    <div class="simple-row-sub"><span class="status-badge ${o.product_type === 'Powerpack' ? 'st-green' : 'st-blue'}">${esc(o.product_type)}</span> ${esc(o.product_spec)} · Qty ${o.quantity}</div>
                  </div>
                  <button class="btn btn-sm btn-secondary" data-action="open-confirm-dispatch" data-id="${o.id}">Dispatch</button>
                </div>
              `).join('')}
          </div>
        </div>
      </section>
    `;
  }

  // ---------- SCREEN 2: STOCK & INVENTORY ----------
  function buildCategoryTreeHtml() {
    const cats = state.inv.categories;
    const roots = cats.filter(c => !c.parent_id);
    const childrenOf = id => cats.filter(c => Number(c.parent_id) === Number(id));
    const totalCount = cats.reduce((s, c) => s + Number(c.direct_variant_count || 0), 0);

    const rows = [`
      <button class="tree-btn ${state.inv.categoryId === 'all' ? 'active' : ''}" data-action="pick-cat" data-id="all" type="button">
        <span>All Categories</span>
        <span class="tree-count">${totalCount}</span>
      </button>
    `];

    for (const root of roots) {
      const kids = childrenOf(root.id);
      const subtreeCount = Number(root.direct_variant_count || 0) + kids.reduce((s, k) => s + Number(k.direct_variant_count || 0), 0);
      rows.push(`
        <button class="tree-btn ${String(state.inv.categoryId) === String(root.id) ? 'active' : ''}" data-action="pick-cat" data-id="${root.id}" type="button">
          <span>${esc(root.name)}</span>
          <span class="tree-count">${subtreeCount}</span>
        </button>
      `);
      const openBranch = [root, ...kids].some(c => String(c.id) === String(state.inv.categoryId));
      for (const kid of (openBranch ? kids : [])) {
        rows.push(`
          <button class="tree-btn child ${String(state.inv.categoryId) === String(kid.id) ? 'active' : ''}" data-action="pick-cat" data-id="${kid.id}" type="button">
            <span>└ ${esc(kid.name)}</span>
            <span class="tree-count">${kid.direct_variant_count || 0}</span>
          </button>
        `);
      }
    }
    return rows.join('');
  }

  function renderInventory() {
    const variants = state.inv.variants;
    return `
      <div class="toolbar">
        <div class="tab-bar">
          <button class="tab-btn ${state.inv.tab === 'stock' ? 'active' : ''}" data-action="inv-tab" data-tab="stock" type="button">Stock Levels (${variants.length})</button>
          <button class="tab-btn ${state.inv.tab === 'ledger' ? 'active' : ''}" data-action="inv-tab" data-tab="ledger" type="button">Movement History (${state.inv.movements.length})</button>
        </div>
        <div class="toolbar-group">
          <button class="btn btn-secondary" data-action="open-new-category" type="button">+ New Category</button>
          <button class="btn btn-primary" data-action="open-quick-add" type="button">+ Quick Add / Custom Spec</button>
        </div>
      </div>

      ${state.inv.tab === 'stock' ? `
        <div class="inventory-layout">
          <aside class="card tree-card">
            <div class="card-header" style="padding:12px 14px">
              <h2 class="card-title" style="font-size:15px">Categories</h2>
            </div>
            <div class="tree-list">${buildCategoryTreeHtml()}</div>
          </aside>

          <section class="card" style="min-width:0">
            <div class="card-header">
              <div class="toolbar-group" style="flex:1">
                <input id="inv-search-input" class="input search-input" type="search" value="${esc(state.inv.q)}" placeholder="Search motor HP, tank size, pipe, SKU, supplier…" />
                <select id="inv-status-select" class="select">
                  <option value="all" ${state.inv.status === 'all' ? 'selected' : ''}>All Statuses</option>
                  <option value="attention" ${state.inv.status === 'attention' ? 'selected' : ''}>Low / Critical / Out</option>
                  <option value="Out of Stock" ${state.inv.status === 'Out of Stock' ? 'selected' : ''}>Out of Stock</option>
                  <option value="Critical" ${state.inv.status === 'Critical' ? 'selected' : ''}>Critical</option>
                  <option value="Low Stock" ${state.inv.status === 'Low Stock' ? 'selected' : ''}>Low Stock</option>
                  <option value="In Stock" ${state.inv.status === 'In Stock' ? 'selected' : ''}>In Stock</option>
                </select>
              </div>
              <div class="simple-row-sub tabular">${variants.length} spec${variants.length === 1 ? '' : 's'} shown</div>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Item &amp; Variant Specs</th>
                    <th>On Hand</th>
                    <th>Reorder Lv.</th>
                    <th>Status</th>
                    <th style="text-align:right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${variants.length === 0 ? `
                    <tr><td colspan="5"><div class="empty-state">No materials match this filter. Try clearing search or click <strong>+ Quick Add / Custom Spec</strong>.</div></td></tr>
                  ` : variants.map(v => {
                    const specEntries = Object.entries(v.specs || {});
                    const rowCls = v.status === 'Out of Stock' ? 'row-out' : (v.status === 'Critical' || v.status === 'Low Stock' ? 'row-alert' : '');
                    return `
                      <tr class="${rowCls}">
                        <td>
                          <div style="font-weight:700;font-size:15px">${esc(v.item_name)} — ${esc(v.label)}</div>
                          <details class="more">
                            <summary><span class="mono">${esc(v.sku)}</span> · Details</summary>
                            <div class="simple-row-sub">${[v.category_path, v.location, v.supplier].filter(Boolean).map(esc).join(' · ')}</div>
                            ${specEntries.length ? `<div class="spec-list">${specEntries.map(([k, val]) => `<span class="spec-pill"><strong>${esc(k)}:</strong> ${esc(val)}</span>`).join('')}</div>` : ''}
                            <div class="row-links">
                              <button class="link-btn" data-action="item-edit" data-id="${v.id}" type="button">Edit item</button>
                              <button class="link-btn danger owner-only" data-action="delete-item" data-id="${v.id}" type="button">Delete item</button>
                            </div>
                          </details>
                        </td>
                        <td>
                          <div class="qty-big">${v.qty_on_hand} <span style="font-size:13px;font-weight:500;color:var(--text-muted)">${esc(v.unit)}</span></div>
                          ${v.upcoming_demand > 0 ? `<div class="simple-row-sub">Needed: <strong>${v.upcoming_demand}</strong></div>` : ''}
                          ${v.ordered_qty > 0 ? `<div class="simple-row-sub" style="color:var(--primary)">Ordered: <strong>${v.ordered_qty}</strong></div>` : ''}
                        </td>
                        <td class="tabular">
                          <button class="chip-btn" data-action="open-edit-variant" data-id="${v.id}" title="Edit threshold or specs">${v.reorder_threshold} ${esc(v.unit)} ✎</button>
                        </td>
                        <td><span class="status-badge ${statusBadgeClass(v.status)}">${esc(v.status)}</span></td>
                        <td>
                          <div class="actions-cell">
                            <button class="btn btn-sm btn-success" data-action="open-move" data-id="${v.id}" data-type="IN">Receive</button>
                            <button class="btn btn-sm btn-secondary" data-action="open-move" data-id="${v.id}" data-type="OUT">Issue</button>
                            <button class="btn btn-sm ${v.needs_reorder_flag ? 'btn-flag-active' : 'btn-secondary'}" aria-label="${v.needs_reorder_flag ? 'Remove reorder flag' : 'Flag for reorder'}" data-action="toggle-reorder" data-id="${v.id}" data-flag="${v.needs_reorder_flag ? 0 : 1}" title="Flag or unflag for reorder">
                              ⚑
                            </button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ` : `
        <section class="card">
          <div class="card-header">
            <div>
              <h2 class="card-title">Stock Movement History (GRN &amp; Issues)</h2>
              <p class="card-desc">Audit trail of every stock receipt, issue, and manual adjustment</p>
            </div>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Date / Time</th>
                  <th></th>
                  <th>Type</th>
                  <th>Material / Spec</th>
                  <th>Quantity</th>
                  <th>Ref / GRN</th>
                  <th>By</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                ${state.inv.movements.map(mv => `
                  <tr>
                    <td class="tabular">${esc(fmtDateTime(mv.created_at))}</td>
                    <td>${mv.movement_type !== 'ADJUST' ? `<button class="link-btn danger owner-only" data-action="delete-movement" data-id="${mv.id}" type="button">Delete</button>` : ''}</td>
                    <td><span class="status-badge ${mv.movement_type === 'IN' ? 'st-green' : mv.movement_type === 'OUT' ? 'st-amber' : 'st-blue'}">${mv.movement_type === 'IN' ? 'Stock In' : mv.movement_type === 'OUT' ? 'Stock Out' : 'Adjusted'}</span></td>
                    <td><strong>${esc(mv.item_name)}</strong><div class="simple-row-sub">${esc(mv.variant_label)} · <span class="mono">${esc(mv.sku)}</span></div></td>
                    <td class="qty-big">${mv.movement_type === 'IN' ? '+' : mv.movement_type === 'OUT' ? '−' : '='}${mv.quantity} ${esc(mv.unit)}</td>
                    <td class="mono">${esc(mv.reference_no || '—')}</td>
                    <td>${esc(mv.actor_name)} <span class="simple-row-sub">(${esc(mv.actor_role)})</span></td>
                    <td class="simple-row-sub">${esc(mv.note || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </section>
      `}
    `;
  }

  // ---------- SCREEN 3: MACHINES & EMPLOYEE PROGRESS ----------
  function renderMachines() {
    const md = state.machinesData;
    const all = md.machines;
    const counts = {
      all: all.length,
      Delayed: all.filter(m => m.status === 'Delayed').length,
      Running: all.filter(m => m.status === 'Running').length,
      Idle: all.filter(m => m.status === 'Idle').length,
      Maintenance: all.filter(m => m.status === 'Maintenance').length,
      Completed: all.filter(m => m.status === 'Completed').length
    };

    const filtered = state.machineFilter === 'all' ? all : all.filter(m => m.status === state.machineFilter);
    const groups = md.groups.filter(g => filtered.some(m => m.group_name === g));

    return `
      <div class="toolbar">
        <div class="toolbar-group">
          ${['all', 'Delayed', 'Running', 'Idle', 'Maintenance', 'Completed'].map(st => `
            <button class="btn btn-sm ${state.machineFilter === st ? 'btn-primary' : 'btn-secondary'}" data-action="machine-filter" data-status="${st}" type="button">
              ${st === 'all' ? 'All Stations' : st} (${counts[st] || 0})
            </button>
          `).join('')}
        </div>
        <button class="btn btn-secondary" data-action="open-new-order" type="button">+ New Work Order</button>
      </div>

      ${groups.map(group => {
        const items = filtered.filter(m => m.group_name === group);
        return `
          <section class="machine-group">
            <div class="group-heading">
              <h3>${esc(group)}</h3>
              <span class="simple-row-sub">${items.length} station${items.length === 1 ? '' : 's'}</span>
            </div>
            <div class="machine-grid">
              ${items.map(m => {
                const borderCls = m.status === 'Delayed' ? 'st-border-delayed'
                  : m.status === 'Running' ? 'st-border-running'
                  : m.status === 'Maintenance' ? 'st-border-maint'
                  : m.status === 'Completed' ? 'st-border-done'
                  : 'st-border-idle';
                const fillCls = m.status === 'Delayed' ? 'red'
                  : m.status === 'Running' ? 'green'
                  : m.status === 'Maintenance' ? 'amber' : '';
                return `
                  <article class="machine-card ${borderCls}">
                    <div class="machine-top">
                      <div>
                        <div class="machine-name">${esc(m.display_name)} <button class="rename-btn" data-action="rename-machine" data-id="${m.id}" type="button">Rename</button></div>
                        <div class="machine-meta">${m.order_no ? `<span class="mono">${esc(m.order_no)}</span>${m.customer_name ? ` · ${esc(m.customer_name)}` : ''}` : 'No active order assigned'}</div>
                      </div>
                      <span class="status-badge ${statusBadgeClass(m.status)}">${esc(m.status)}</span>
                    </div>

                    <div class="machine-task">${m.current_task ? esc(m.current_task) : '<span style="color:var(--text-muted);font-weight:500">Station is free / waiting for assignment</span>'}</div>

                    <div>
                      <div style="display:flex;justify-content:space-between;font-size:13px;font-weight:700;margin-bottom:5px">
                        <span>Progress</span>
                        <span class="tabular">${m.pieces_total ? `${m.pieces_done} of ${m.pieces_total} pieces · ` : ''}${m.progress_pct}%</span>
                      </div>
                      <div class="progress-track">
                        <div class="progress-fill ${fillCls}" style="width:${m.progress_pct}%"></div>
                      </div>
                    </div>

                    <div class="machine-meta">
                      <strong>Employee:</strong> ${esc(m.employee_name || 'Unassigned')}
                      ${m.target_date ? ` · <strong>Target:</strong> ${esc(fmtDate(m.target_date))}` : ''}
                    </div>

                    ${(m.status === 'Delayed' || m.status === 'Maintenance') && (m.delay_reason || m.delay_notes) ? `
                      <div class="delay-callout">
                        <strong>Reason: ${esc(m.delay_reason || 'Check notes')}</strong>
                        ${m.delay_notes ? `<div style="margin-top:3px">${esc(m.delay_notes)}</div>` : ''}
                      </div>
                    ` : ''}

                    <button class="btn btn-primary" data-action="open-progress" data-id="${m.id}" type="button" style="width:100%;margin-top:auto">Log Progress</button>
                  </article>
                `;
              }).join('')}
            </div>
          </section>
        `;
      }).join('')}

      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Recent Progress &amp; Delay Logs</h2>
            <p class="card-desc">Latest updates recorded by supervisors</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Station</th>
                <th>Employee</th>
                <th>Order</th>
                <th>Progress</th>
                <th>Status / Delay Reason</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              ${md.recentLogs.map(log => `
                <tr>
                  <td class="tabular">${esc(fmtDateTime(log.created_at))}</td>
                  <td><strong>${esc(log.machine_name)}</strong></td>
                  <td>${esc(log.employee_name || '—')}</td>
                  <td class="mono">${esc(log.order_no || '—')}</td>
                  <td class="tabular"><strong>${log.progress_pct}%</strong></td>
                  <td>
                    <span class="status-badge ${statusBadgeClass(log.status)}">${esc(log.status)}</span>
                    ${log.delay_reason ? `<div class="simple-row-sub"><strong>${esc(log.delay_reason)}</strong></div>` : ''}
                  </td>
                  <td class="simple-row-sub">${esc(log.notes || '—')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  // ---------- SCREEN 4: READY TO DISPATCH ----------
  function renderDispatch() {
    const dd = state.dispatchData;
    const ready = dd.ready;
    const powerpacks = ready.filter(r => r.product_type === 'Powerpack').reduce((s, r) => s + Number(r.quantity || 1), 0);
    const cylinders = ready.filter(r => r.product_type === 'Cylinder').reduce((s, r) => s + Number(r.quantity || 1), 0);

    return `
      <div class="toolbar">
        <div>
          <h2 class="card-title" style="font-size:18px">${ready.length} order${ready.length === 1 ? '' : 's'} waiting</h2>
          <p class="card-desc">${powerpacks} powerpack${powerpacks === 1 ? '' : 's'} · ${cylinders} cylinder${cylinders === 1 ? '' : 's'}</p>
        </div>
        <button class="btn btn-primary" data-action="open-add-dispatch" type="button">+ Mark / Add Ready Unit</button>
      </div>

      ${ready.length === 0 ? `
        <div class="card"><div class="empty-state">No completed Powerpacks or Cylinders waiting for dispatch right now.</div></div>
      ` : `
        <div class="dispatch-grid">
          ${ready.map(o => `
            <article class="dispatch-card ${o.product_type === 'Cylinder' ? 'type-cylinder' : ''}">
              <div class="machine-top">
                <div>
                  <div class="simple-row-sub"><span class="mono">${esc(o.order_no)}</span> · Due ${esc(fmtDate(o.due_date))}</div>
                  <div class="machine-name" style="margin-top:2px">${esc(o.customer_name)}</div>
                </div>
                <span class="status-badge ${o.product_type === 'Powerpack' ? 'st-green' : 'st-blue'}">${esc(o.product_type)}</span>
              </div>
              <div style="font-size:15px;font-weight:700">${esc(o.product_spec)}</div>
              <div style="font-size:14px">Quantity: <strong class="tabular">${o.quantity} unit${o.quantity === 1 ? '' : 's'}</strong></div>
              <div style="background:var(--surface-alt);border:1px solid var(--border);border-radius:7px;padding:9px 11px;font-size:13px;color:var(--text-muted)">
                <strong style="color:var(--text)">QC Note:</strong> ${esc(o.qc_notes || 'Cleared for dispatch')}
              </div>
              <button class="btn btn-success btn-lg" data-action="open-confirm-dispatch" data-id="${o.id}" type="button" style="width:100%;margin-top:auto">
                ✓ Confirm Dispatch
              </button>
            </article>
          `).join('')}
        </div>
      `}

      <section class="card">
        <div class="card-header">
          <div>
            <h2 class="card-title">Dispatched History</h2>
            <p class="card-desc">Recently delivered orders with challan references</p>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Order #</th>
                <th>Customer</th>
                <th>Type</th>
                <th>Specification</th>
                <th>Qty</th>
                <th>Challan / Ref</th>
                <th>Dispatched</th>
              </tr>
            </thead>
            <tbody>
              ${dd.dispatched.map(o => `
                <tr>
                  <td class="mono">${esc(o.order_no)}</td>
                  <td><strong>${esc(o.customer_name)}</strong></td>
                  <td><span class="status-badge ${o.product_type === 'Powerpack' ? 'st-green' : 'st-blue'}">${esc(o.product_type)}</span></td>
                  <td>${esc(o.product_spec)}</td>
                  <td class="tabular"><strong>${o.quantity}</strong></td>
                  <td class="mono">${esc(o.dispatch_ref || '—')}</td>
                  <td class="tabular">${esc(fmtDateTime(o.dispatched_at))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  // ---------- SCREEN 5: REORDER ALERTS ----------
  function renderReorders() {
    const rd = state.reordersData;
    const alerts = rd.alerts;

    return `
      <div class="toolbar">
        <div>
          <h2 class="card-title" style="font-size:18px">${alerts.length} Material${alerts.length === 1 ? '' : 's'} Needing Reorder</h2>
          <p class="card-desc">Auto-calculated from reorder levels, upcoming assembly demand &amp; manual flags · Est. spend: <strong class="tabular">${inr(rd.estimatedSpend)}</strong></p>
        </div>
        <div class="toolbar-group">
          <button class="btn btn-secondary" data-action="copy-reorder-list" type="button">Copy Order List</button>
          <a class="btn btn-primary" href="/api/reorders/export" style="text-decoration:none">Export CSV</a>
        </div>
      </div>

      <section class="card">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Material / Spec</th>
                <th>Status</th>
                <th>On Hand</th>
                <th>Suggested Order</th>
                <th style="text-align:right">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${alerts.length === 0 ? `
                <tr><td colspan="5"><div class="empty-state">Great news! Nothing is below reorder level right now.</div></td></tr>
              ` : alerts.map(v => `
                <tr>
                  <td>
                    <div style="font-weight:700">${esc(v.item_name)} — ${esc(v.label)}</div>
                    <div class="simple-row-sub"><span class="mono">${esc(v.sku)}</span> · ${esc(v.supplier || 'No supplier')}</div>
                  </td>
                  <td>
                    <span class="status-badge ${statusBadgeClass(v.status)}">${esc(v.status)}</span>
                    ${v.alert_reasons.some(r => r !== v.status) ? `<div class="simple-row-sub">${esc(v.alert_reasons.filter(r => r !== v.status).join(' · '))}</div>` : ''}
                    ${v.demand_orders ? `<div class="simple-row-sub">For: <span class="mono">${esc(v.demand_orders)}</span></div>` : ''}
                  </td>
                  <td class="qty-big">${v.qty_on_hand} <span style="font-size:12px;font-weight:500;color:var(--text-muted)">${esc(v.unit)}</span>
                    <div class="simple-row-sub">Min: ${v.reorder_threshold}</div>
                  </td>
                  <td class="tabular">
                    <strong style="font-size:16px;color:var(--primary)">${v.suggested_order_qty} ${esc(v.unit)}</strong>
                    ${v.ordered_qty > 0 ? `<div class="simple-row-sub" style="color:var(--green)">PO Placed: ${v.ordered_qty}</div>` : ''}
                  </td>
                  <td>
                    <div class="actions-cell">
                      <button class="btn btn-sm btn-success" data-action="open-move" data-id="${v.id}" data-type="IN">Receive</button>
                      <button class="btn btn-sm btn-secondary" data-action="open-mark-ordered" data-id="${v.id}" data-suggested="${v.suggested_order_qty}">${v.ordered_qty > 0 ? 'Update PO' : 'Mark Ordered'}</button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </section>
    `;
  }

  // ---------- STOCK RECEIVED ----------
  const localDate = (daysAgo = 0) => {
    const d = new Date();
    d.setDate(d.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const receivedFilter = { from: localDate(29), to: localDate(), q: '' };

  async function showReceived() {
    const f = receivedFilter;
    const { rows } = await API.received(f);
    const amount = rows.reduce((t, r) => t + (r.rate || 0) * r.quantity, 0);
    const ranges = [['Today', localDate(), localDate()], ['Last 7 days', localDate(6), localDate()], ['Last 30 days', localDate(29), localDate()], ['All', '', '']];
    const day = d => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    document.getElementById('main-content').innerHTML = `
      <div class="toolbar">
        <div class="toolbar-group">
          ${ranges.map(([t, from, to]) => `<button class="btn btn-sm ${f.from === from && f.to === to ? 'btn-primary' : 'btn-secondary'}" data-action="received-range" data-from="${from}" data-to="${to}" type="button">${t}</button>`).join('')}
        </div>
        <a class="btn btn-secondary" href="/api/received/export?${esc(new URLSearchParams(f).toString())}" style="text-decoration:none">Download Excel (CSV)</a>
      </div>
      <div class="toolbar-group">
        <label>From <input class="input received-filter" type="date" name="from" value="${f.from}" /></label>
        <label>To <input class="input received-filter" type="date" name="to" value="${f.to}" /></label>
        <input class="input search-input received-filter" type="search" name="q" value="${esc(f.q)}" placeholder="Material, supplier or bill no, then Enter" />
      </div>
      <div><strong>${rows.length}</strong> entr${rows.length === 1 ? 'y' : 'ies'} · Total value <strong>${inr(amount)}</strong>${rows.some(r => !r.rate) ? ' (entries without a rate are not counted)' : ''}</div>
      <section class="card">
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Date</th><th>Material</th><th>Supplier</th><th>Quantity</th><th>Rate</th><th>Amount</th><th>Bill / GRN</th><th>Received by</th><th class="owner-only"></th></tr></thead>
            <tbody>
              ${rows.length ? rows.map(r => `
                <tr>
                  <td>${esc(day(r.date))}</td>
                  <td><strong>${esc(r.item_name)}</strong><div class="simple-row-sub">${esc(r.variant_label)} · <span class="mono">${esc(r.sku)}</span> · ${esc(r.category)}</div>${r.note ? `<div class="simple-row-sub">${esc(r.note)}</div>` : ''}</td>
                  <td>${esc(r.supplier || '—')}</td>
                  <td class="qty-big">${r.quantity} ${esc(r.unit)}</td>
                  <td class="tabular">${r.rate ? `₹${r.rate.toLocaleString('en-IN')}` : '—'}</td>
                  <td class="tabular">${r.rate ? inr(r.rate * r.quantity) : '—'}</td>
                  <td class="mono">${esc(r.reference_no || '—')}</td>
                  <td>${esc(r.actor_name)}</td>
                  <td class="owner-only"><button class="link-btn danger" data-action="delete-movement" data-id="${r.id}" type="button">Delete</button></td>
                </tr>`).join('') : '<tr><td colspan="9"><div class="empty-state">No stock received in these dates.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </section>`;
  }

  // ---------- ORDER TRACKING ----------
  const HOURS_PER_DAY = 8;
  const hrs = n => `${Math.round(n * 10) / 10} hr`;

  function renderTracking() {
    const { orders } = state.tracking;
    if (!orders.length) return '<div class="card"><div class="empty-state">No active orders.</div></div>';
    return orders.map(o => {
      const total = o.steps.reduce((t, s) => t + s.est_hours, 0);
      const done = o.steps.reduce((t, s) => t + s.est_hours * s.done_pct / 100, 0);
      const left = total - done;
      const pct = total ? Math.round(done / total * 100) : 0;
      const open = o.steps.filter(s => s.done_pct < 100);
      const now = open[0];
      const next = open[1];
      return `
        <article class="card track-card">
          <div class="machine-top">
            <div>
              <div class="machine-name">${esc(o.customer_name)}</div>
              <div class="simple-row-sub"><span class="mono">${esc(o.order_no)}</span> · ${esc(o.product_spec)} · Qty ${o.quantity} · Due ${esc(fmtDate(o.due_date))}</div>
            </div>
            <button class="btn btn-sm btn-secondary" data-action="edit-steps" data-id="${o.id}" type="button">${total ? 'Update' : 'Add machine steps'}</button>
          </div>
          ${total ? `
            <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
            <div class="track-summary">
              <div><span>Completed</span><strong>${pct}%</strong></div>
              <div><span>Working on</span><strong>${now ? esc(now.machine_name) : 'All steps done'}</strong></div>
              <div><span>Next machine</span><strong>${next ? esc(next.machine_name) : '—'}</strong></div>
              <div><span>Estimated time left</span><strong>${left > 0 ? `${hrs(left)} (about ${Math.ceil(left / HOURS_PER_DAY)} day${left > HOURS_PER_DAY ? 's' : ''})` : '0 hr'}</strong></div>
            </div>
            ${now && now.machine_status === 'Delayed' ? `<div class="delay-callout">Delayed on ${esc(now.machine_name)}: ${esc(now.delay_reason || 'see Machines & Work')}. Waiting time is not included in the estimate.</div>` : ''}
            <ol class="track-steps">
              ${o.steps.map(s => `<li><span>${esc(s.machine_name)}</span><span class="tabular">${s.done_pct >= 100 ? 'Done' : `${s.done_pct}% done`} · ${hrs(s.est_hours * (100 - s.done_pct) / 100)} left</span></li>`).join('')}
            </ol>
          ` : '<div class="simple-row-sub">No machine steps added yet.</div>'}
        </article>
      `;
    }).join('');
  }

  function openStepsModal(orderId) {
    const o = state.tracking.orders.find(x => x.id === Number(orderId));
    const row = (s = {}) => `
      <div class="step-row">
        <select class="select" name="machine_id" required aria-label="Machine">
          <option value="">Machine…</option>
          ${state.tracking.machines.map(m => `<option value="${m.id}" ${m.id === s.machine_id ? 'selected' : ''}>${esc(m.display_name)}</option>`).join('')}
        </select>
        <input class="input" name="est_hours" type="number" min="0.5" step="0.5" required value="${s.est_hours || ''}" aria-label="Total hours" />
        <input class="input" name="done_pct" type="number" min="0" max="100" required value="${s.done_pct || 0}" aria-label="Percent done" />
        <button class="icon-btn" type="button" data-remove aria-label="Remove step">✕</button>
      </div>`;
    openModal({
      title: `Machine steps · ${o.order_no}`,
      subtitle: 'Add machines in the order the work happens',
      html: `
        <form id="steps-form">
          <div class="step-row form-label"><span>Machine</span><span>Total hours</span><span>% done</span><span></span></div>
          <div id="step-list">${(o.steps.length ? o.steps : [{}]).map(row).join('')}</div>
          <button class="btn btn-secondary" id="add-step" type="button">+ Add next machine</button>
          <div class="modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Save</button>
          </div>
        </form>`
    });
    const form = document.getElementById('steps-form');
    document.getElementById('add-step').addEventListener('click', () => document.getElementById('step-list').insertAdjacentHTML('beforeend', row()));
    form.addEventListener('click', e => { if (e.target.closest('[data-remove]')) e.target.closest('.step-row').remove(); });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const steps = [...document.querySelectorAll('#step-list .step-row')].map(r =>
        Object.fromEntries([...r.querySelectorAll('[name]')].map(i => [i.name, Number(i.value)])));
      try {
        await API.saveSteps(o.id, steps);
        closeModal();
        toast('Order steps saved');
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  function openRenameModal(id) {
    const m = state.machinesData.machines.find(x => x.id === id);
    openModal({
      title: 'Rename machine',
      maxWidth: '420px',
      html: `
        <form id="rename-form">
          <input class="input" name="name" value="${esc(m.display_name)}" maxlength="40" required aria-label="Machine name" style="width:100%;margin-bottom:14px" />
          <div class="modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Save</button>
          </div>
        </form>`
    });
    const form = document.getElementById('rename-form');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await API.renameMachine(id, form.elements.name.value);
        closeModal();
        toast('Machine renamed');
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  // ---------- MODALS ----------
  async function ensureInventoryLoaded() {
    if (!state.inv.variants.length) {
      const res = await API.inventory();
      state.inv.categories = res.categories;
      state.inv.items = res.items;
      state.inv.variants = res.variants;
    }
  }

  async function openMoveStockModal(variantId, defaultType = 'IN') {
    await ensureInventoryLoaded();
    const v = variantId ? state.inv.variants.find(x => x.id === Number(variantId)) : state.inv.variants[0];
    if (!v) return toast('Add a raw material first.', 'warn');

    openModal({
      title: defaultType === 'IN' ? 'Receive Stock (GRN)' : defaultType === 'OUT' ? 'Issue Stock to Floor' : 'Adjust Stock Count',
      subtitle: 'Updates SQLite inventory and records who moved the material',
      html: `
        <form id="move-stock-form" class="form-grid">
          <div class="form-field full">
            <div class="radio-row">
              <label class="radio-card"><input type="radio" name="movement_type" value="IN" ${defaultType === 'IN' ? 'checked' : ''} /> Stock In (GRN)</label>
              <label class="radio-card"><input type="radio" name="movement_type" value="OUT" ${defaultType === 'OUT' ? 'checked' : ''} /> Stock Out (Issue)</label>
              <label class="radio-card"><input type="radio" name="movement_type" value="ADJUST" ${defaultType === 'ADJUST' ? 'checked' : ''} /> Set Exact Qty</label>
            </div>
          </div>
          <div class="form-field full">
            <label class="form-label" for="move-variant">Material &amp; Variant</label>
            <select id="move-variant" name="variant_id" class="select" required>
              ${state.inv.variants.map(x => `<option value="${x.id}" ${x.id === v.id ? 'selected' : ''}>${esc(x.item_name)} — ${esc(x.label)} (${x.qty_on_hand} ${esc(x.unit)} in stock)</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="move-qty">Quantity *</label>
            <input id="move-qty" name="quantity" type="number" step="any" min="0.01" value="${defaultType === 'IN' && v.suggested_order_qty > 0 ? v.suggested_order_qty : 1}" class="input tabular" required />
          </div>
          <div class="form-field">
            <label class="form-label" for="move-ref">GRN / Order Reference</label>
            <input id="move-ref" name="reference_no" class="input" placeholder="${defaultType === 'IN' ? 'e.g. GRN-425' : 'e.g. PW-2026-201'}" />
          </div>
          <div class="form-field move-purchase">
            <label class="form-label" for="move-date">Date received</label>
            <input id="move-date" name="received_on" type="date" class="input" value="${localDate()}" max="${localDate()}" />
          </div>
          <div class="form-field move-purchase">
            <label class="form-label" for="move-supplier">Supplier</label>
            <input id="move-supplier" name="supplier" class="input" value="${esc(v.supplier || '')}" />
          </div>
          <div class="form-field full move-purchase">
            <label class="form-label" for="move-rate">Rate per unit (₹)</label>
            <input id="move-rate" name="rate" type="number" step="0.01" min="0" class="input tabular" placeholder="As per the bill" />
          </div>
          <div class="form-field full">
            <label class="form-label" for="move-note">Note (optional)</label>
            <input id="move-note" name="note" class="input" placeholder="Supplier name, bill #, or machine/job issued to" />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-success btn-lg" type="submit">Save Stock Movement</button>
          </div>
        </form>
      `
    });

    const moveForm = document.getElementById('move-stock-form');
    const showPurchaseFields = () => moveForm.querySelectorAll('.move-purchase').forEach(el =>
      el.classList.toggle('hidden', moveForm.elements.movement_type.value !== 'IN'));
    moveForm.addEventListener('change', e => {
      if (e.target.name === 'movement_type') showPurchaseFields();
      if (e.target.name === 'variant_id') {
        moveForm.elements.supplier.value = state.inv.variants.find(x => x.id === Number(e.target.value))?.supplier || '';
      }
    });
    showPurchaseFields();

    document.getElementById('move-stock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await API.moveStock(Number(fd.get('variant_id')), {
          movement_type: fd.get('movement_type'),
          quantity: Number(fd.get('quantity')),
          reference_no: fd.get('reference_no'),
          note: fd.get('note'),
          received_on: fd.get('received_on'),
          supplier: fd.get('supplier'),
          rate: Number(fd.get('rate')),
          ...actorPayload()
        });
        closeModal();
        toast(`Stock updated: ${res.variant.label} is now ${res.variant.qty_on_hand} ${res.variant.unit}`);
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  async function openQuickAddModal() {
    await ensureInventoryLoaded();
    const cats = state.inv.categories;
    const items = state.inv.items;
    const motorPresets = ['1', '2', '3', '5', '7.5', '10', '15', '20', '25', '30', '40', '50'];

    openModal({
      title: 'Quick Add / Custom Spec',
      subtitle: 'Add a new motor HP (1–50), custom tank size, manifold, or any new sub-part without code changes',
      maxWidth: '680px',
      html: `
        <form id="quick-add-form" class="form-grid">
          <div class="form-field full">
            <div class="radio-row" style="grid-template-columns:1fr 1fr">
              <label class="radio-card"><input type="radio" name="mode" value="existing" checked /> Add Spec to Existing Item</label>
              <label class="radio-card"><input type="radio" name="mode" value="new" /> Create New Item</label>
            </div>
          </div>

          <div id="qa-existing-wrap" class="form-field full">
            <label class="form-label" for="qa-item-id">Select Existing Item</label>
            <select id="qa-item-id" name="item_id" class="select">
              ${items.map(it => {
                const c = cats.find(cc => cc.id === it.category_id);
                return `<option value="${it.id}" data-cat="${it.category_id}">${esc(it.name)} (${esc(c ? c.name : '')})</option>`;
              }).join('')}
            </select>
          </div>

          <div id="qa-new-wrap" class="form-field full hidden">
            <div class="form-grid">
              <div class="form-field">
                <label class="form-label" for="qa-cat-id">Category / Sub-Category *</label>
                <select id="qa-cat-id" name="category_id" class="select">
                  ${cats.map(c => {
                    const p = c.parent_id ? cats.find(x => x.id === c.parent_id) : null;
                    return `<option value="${c.id}">${p ? `${esc(p.name)} › ` : ''}${esc(c.name)}</option>`;
                  }).join('')}
                </select>
              </div>
              <div class="form-field">
                <label class="form-label" for="qa-item-name">Item Name *</label>
                <input id="qa-item-name" name="item_name" class="input" placeholder="e.g. Custom Powerpack Manifold" />
              </div>
              <div class="form-field">
                <label class="form-label" for="qa-unit">Unit</label>
                <input id="qa-unit" name="unit" class="input" value="pcs" placeholder="pcs / m / kg / sets / L" />
              </div>
              <div class="form-field">
                <label class="form-label" for="qa-supplier">Supplier (optional)</label>
                <input id="qa-supplier" name="supplier" class="input" placeholder="Vendor name" />
              </div>
            </div>
          </div>

          <div id="qa-presets-box" class="form-field full"></div>

          <div class="form-field full">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">
              <label class="form-label">Variant Specifications (Custom Key / Value)</label>
              <button type="button" class="btn btn-sm btn-secondary" id="qa-add-spec-btn">+ Add Spec Field</button>
            </div>
            <div id="qa-specs-container" style="display:flex;flex-direction:column;gap:8px"></div>
            <div class="form-help">Examples: HP = 12.5, Mount Type = Foot Flange, Dimensions (mm) = 1100×600×550, Manifold Size = 04</div>
          </div>

          <div class="form-field full">
            <label class="form-label" for="qa-label">Display Label (auto-built if blank)</label>
            <input id="qa-label" name="label" class="input" placeholder="e.g. 12.5 HP · Foot Flange" />
          </div>

          <div class="form-field">
            <label class="form-label" for="qa-qty">Opening Quantity</label>
            <input id="qa-qty" name="qty_on_hand" type="number" step="any" min="0" value="0" class="input tabular" />
          </div>
          <div class="form-field">
            <label class="form-label" for="qa-reorder">Reorder Threshold</label>
            <input id="qa-reorder" name="reorder_threshold" type="number" step="any" min="0" value="2" class="input tabular" />
          </div>
          <div class="form-field">
            <label class="form-label" for="qa-cost">Unit Cost (₹)</label>
            <input id="qa-cost" name="unit_cost" type="number" step="any" min="0" value="0" class="input tabular" />
          </div>
          <div class="form-field">
            <label class="form-label" for="qa-sku">SKU (auto if blank)</label>
            <input id="qa-sku" name="sku" class="input mono" placeholder="Auto-generated" />
          </div>

          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary btn-lg" type="submit">Save Spec to Inventory</button>
          </div>
        </form>
      `
    });

    const specsContainer = document.getElementById('qa-specs-container');
    const presetsBox = document.getElementById('qa-presets-box');
    const modeInputs = document.querySelectorAll('input[name="mode"]');
    const itemSel = document.getElementById('qa-item-id');
    const catSel = document.getElementById('qa-cat-id');

    function addSpecRow(key = '', val = '') {
      const row = document.createElement('div');
      row.className = 'spec-row';
      row.innerHTML = `
        <input type="text" class="input spec-key" placeholder="Field (e.g. HP)" value="${esc(key)}" />
        <input type="text" class="input spec-val" placeholder="Value (e.g. 25)" value="${esc(val)}" />
        <button type="button" class="icon-btn" title="Remove field">✕</button>
      `;
      row.querySelector('button').onclick = () => row.remove();
      specsContainer.appendChild(row);
    }

    function setSpecValue(fieldKey, val) {
      const rows = [...specsContainer.querySelectorAll('.spec-row')];
      const match = rows.find(r => r.querySelector('.spec-key').value.trim().toLowerCase() === fieldKey.toLowerCase());
      if (match) match.querySelector('.spec-val').value = val;
      else addSpecRow(fieldKey, val);
    }

    function loadTemplateForCategory(catId) {
      const cat = cats.find(c => c.id === Number(catId));
      specsContainer.innerHTML = '';
      const tpl = cat && Array.isArray(cat.spec_template) && cat.spec_template.length
        ? cat.spec_template
        : ['Size / Spec'];
      tpl.forEach(k => addSpecRow(k, ''));

      presetsBox.innerHTML = '';
      if (!cat) return;
      const nm = cat.name.toLowerCase();
      if (nm.includes('motor')) {
        presetsBox.innerHTML = `
          <div class="form-label" style="margin-bottom:6px">Quick HP Presets (or type any HP 1–50):</div>
          <div class="chip-row" style="margin-bottom:8px">
            ${motorPresets.map(hp => `<button type="button" class="chip-btn" data-preset-k="HP" data-preset-v="${hp}">${hp} HP</button>`).join('')}
          </div>
          <div class="chip-row">
            ${['Foot Flange', 'Flange', 'Foot'].map(mt => `<button type="button" class="chip-btn" data-preset-k="Mount Type" data-preset-v="${mt}">${mt}</button>`).join('')}
          </div>
        `;
      } else if (nm.includes('manifold')) {
        presetsBox.innerHTML = `
          <div class="form-label" style="margin-bottom:6px">Quick Manifold Sizes:</div>
          <div class="chip-row">
            ${['01', '03', '04', '06'].map(sz => `<button type="button" class="chip-btn" data-preset-k="Manifold Size" data-preset-v="${sz}">Size ${sz}</button>`).join('')}
          </div>
        `;
      }
      presetsBox.querySelectorAll('[data-preset-k]').forEach(btn => {
        btn.onclick = () => setSpecValue(btn.dataset.presetK, btn.dataset.presetV);
      });
    }

    function syncTemplate() {
      const mode = document.querySelector('input[name="mode"]:checked').value;
      document.getElementById('qa-existing-wrap').classList.toggle('hidden', mode !== 'existing');
      document.getElementById('qa-new-wrap').classList.toggle('hidden', mode !== 'new');
      if (mode === 'existing') {
        const opt = itemSel.options[itemSel.selectedIndex];
        loadTemplateForCategory(opt ? opt.dataset.cat : cats[0]?.id);
      } else {
        loadTemplateForCategory(catSel.value);
      }
    }

    modeInputs.forEach(r => r.addEventListener('change', syncTemplate));
    itemSel.addEventListener('change', syncTemplate);
    catSel.addEventListener('change', syncTemplate);
    document.getElementById('qa-add-spec-btn').onclick = () => addSpecRow('', '');
    syncTemplate();

    document.getElementById('quick-add-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const mode = fd.get('mode');
      const specs = {};
      specsContainer.querySelectorAll('.spec-row').forEach(row => {
        const k = row.querySelector('.spec-key').value.trim();
        const v = row.querySelector('.spec-val').value.trim();
        if (k && v) specs[k] = v;
      });
      const payload = {
        specs,
        label: fd.get('label'),
        sku: fd.get('sku'),
        qty_on_hand: Number(fd.get('qty_on_hand')) || 0,
        reorder_threshold: Number(fd.get('reorder_threshold')) || 0,
        unit_cost: Number(fd.get('unit_cost')) || 0,
        ...actorPayload()
      };
      if (mode === 'existing') {
        payload.item_id = Number(fd.get('item_id'));
      } else {
        payload.category_id = Number(fd.get('category_id'));
        payload.item_name = fd.get('item_name');
        payload.unit = fd.get('unit') || 'pcs';
        payload.supplier = fd.get('supplier') || '';
      }
      try {
        const res = await API.quickAdd(payload);
        closeModal();
        toast(`Added ${res.variant.item_name} — ${res.variant.label}`);
        state.route = 'inventory';
        state.inv.tab = 'stock';
        state.inv.categoryId = 'all';
        document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.route === 'inventory'));
        document.getElementById('page-title').textContent = ROUTE_META.inventory.title;
        document.getElementById('page-subtitle').textContent = ROUTE_META.inventory.subtitle;
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  async function openNewCategoryModal() {
    await ensureInventoryLoaded();
    const roots = state.inv.categories.filter(c => !c.parent_id);
    openModal({
      title: 'Add New Category / Sub-Category',
      subtitle: 'Organize new hydraulic sub-parts cleanly under any existing group',
      maxWidth: '500px',
      html: `
        <form id="new-cat-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="nc-name">Category Name *</label>
            <input id="nc-name" name="name" class="input" required placeholder="e.g. Bell Housings & Couplings" />
          </div>
          <div class="form-field full">
            <label class="form-label" for="nc-parent">Parent Category (optional)</label>
            <select id="nc-parent" name="parent_id" class="select">
              <option value="">Top-Level Category</option>
              ${roots.map(r => `<option value="${r.id}">${esc(r.name)}</option>`).join('')}
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label" for="nc-tpl">Default Spec Fields (comma-separated)</label>
            <input id="nc-tpl" name="spec_template" class="input" placeholder="e.g. Size, Material, Bore / Shaft" />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Create Category</button>
          </div>
        </form>
      `
    });
    document.getElementById('new-cat-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await API.createCategory({
          name: fd.get('name'),
          parent_id: fd.get('parent_id') || null,
          spec_template: fd.get('spec_template')
        });
        closeModal();
        toast(`Category "${res.category.name}" created`);
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  function openEditVariantModal(variantId) {
    const v = state.inv.variants.find(x => x.id === Number(variantId));
    if (!v) return;
    openModal({
      title: `Edit Spec & Threshold`,
      subtitle: `${v.item_name} (${v.sku})`,
      maxWidth: '500px',
      html: `
        <form id="edit-var-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="ev-label">Label</label>
            <input id="ev-label" name="label" class="input" value="${esc(v.label)}" required />
          </div>
          <div class="form-field">
            <label class="form-label" for="ev-threshold">Reorder Threshold (${esc(v.unit)})</label>
            <input id="ev-threshold" name="reorder_threshold" type="number" step="any" min="0" class="input tabular" value="${v.reorder_threshold}" required />
          </div>
          <div class="form-field">
            <label class="form-label" for="ev-cost">Est. Unit Cost (₹)</label>
            <input id="ev-cost" name="unit_cost" type="number" step="any" min="0" class="input tabular" value="${v.unit_cost}" />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Save Changes</button>
          </div>
        </form>
      `
    });
    document.getElementById('edit-var-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await API.updateVariant(v.id, {
          label: fd.get('label'),
          reorder_threshold: Number(fd.get('reorder_threshold')),
          unit_cost: Number(fd.get('unit_cost'))
        });
        closeModal();
        toast(`Updated ${v.sku}`);
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  async function openLogProgressModal(machineId) {
    if (!state.machinesData) state.machinesData = await API.machines();
    const md = state.machinesData;
    const m = md.machines.find(x => x.id === Number(machineId));
    if (!m) return;
    const orderQty = id => md.activeOrders.find(o => o.id === Number(id))?.quantity;
    const startTotal = m.pieces_total || orderQty(m.order_id) || 1;

    openModal({
      title: `Log Progress — ${m.display_name}`,
      subtitle: `Station group: ${m.group_name}`,
      maxWidth: '620px',
      html: `
        <form id="log-progress-form" class="form-grid">
          <div class="form-field">
            <label class="form-label" for="lp-status">Status *</label>
            <select id="lp-status" name="status" class="select" required>
              ${['Running', 'Delayed', 'Completed', 'Idle', 'Maintenance'].map(st => `<option value="${st}" ${m.status === st ? 'selected' : ''}>${st}</option>`).join('')}
            </select>
          </div>
          <div class="form-field">
            <label class="form-label" for="lp-total">Total pieces</label>
            <input id="lp-total" name="pieces_total" type="number" min="1" step="1" class="input" value="${startTotal}" required />
          </div>
          <div class="form-field full" id="lp-count">
            <label class="form-label" for="lp-done">Pieces done</label>
            <input id="lp-done" name="pieces_done" type="number" min="0" step="1" class="input" value="${m.pieces_done ?? Math.floor(m.progress_pct * startTotal / 100)}" />
          </div>
          <div class="form-field full" id="lp-single">
            <span class="form-label">How far is it?</span>
            <div class="chip-row">
              ${[['Not started', 0], ['Started', 10], ['Half done', 50], ['Done', 100]].map(([t, v]) => `<button class="chip-btn" type="button" data-pct="${v}">${t}</button>`).join('')}
            </div>
          </div>
          <input id="lp-pct" name="progress_pct" type="hidden" value="${m.progress_pct}" />
          <div class="form-field">
            <label class="form-label" for="lp-emp">Assigned Employee</label>
            <input id="lp-emp" name="employee_name" class="input" value="${esc(m.employee_name || '')}" placeholder="Type a name" autocomplete="off" />
          </div>
          <div class="form-field">
            <label class="form-label" for="lp-order">Work Order No.</label>
            <input id="lp-order" name="order_no" class="input" value="${esc(m.order_no || '')}" placeholder="Type an order number" autocomplete="off" />
          </div>
          <div class="form-field full">
            <label class="form-label" for="lp-task">Current Task / Part</label>
            <input id="lp-task" name="current_task" class="input" value="${esc(m.current_task || '')}" placeholder="e.g. Honing 80mm barrel or Wiring 10HP Powerpack" />
          </div>

          <div id="lp-delay-wrap" class="form-field full ${(m.status === 'Delayed' || m.status === 'Maintenance') ? '' : 'hidden'}" style="background:var(--red-bg);border:1px solid var(--red-border);border-radius:8px;padding:12px">
            <div class="form-field" style="margin-bottom:10px">
              <label class="form-label" for="lp-reason" style="color:var(--red)">Delay Reason (Required when Delayed) *</label>
              <select id="lp-reason" name="delay_reason" class="select">
                <option value="">Select a delay reason…</option>
                ${md.delayReasons.map(r => `<option value="${esc(r)}" ${m.delay_reason === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}
              </select>
            </div>
            <div class="form-field">
              <label class="form-label" for="lp-notes">Delay Details / Action Needed</label>
              <textarea id="lp-notes" name="delay_notes" class="textarea" placeholder="Explain what is holding this up and expected ETA…">${esc(m.delay_notes || '')}</textarea>
            </div>
          </div>

          <div id="lp-ready-wrap" class="form-field full ${m.status === 'Completed' ? '' : 'hidden'}">
            <label style="display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700;cursor:pointer">
              <input type="checkbox" name="mark_order_ready" value="1" style="width:18px;height:18px" />
              Also move linked Work Order to "Ready to Dispatch"
            </label>
          </div>

          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary btn-lg" type="submit">Save Progress Update</button>
          </div>
        </form>
      `
    });

    const stSel = document.getElementById('lp-status');
    const pctInput = document.getElementById('lp-pct');
    const totalInput = document.getElementById('lp-total');
    const doneInput = document.getElementById('lp-done');
    const chips = [...document.querySelectorAll('#lp-single [data-pct]')];
    const sync = () => {
      const single = Number(totalInput.value) <= 1;
      document.getElementById('lp-count').classList.toggle('hidden', single);
      document.getElementById('lp-single').classList.toggle('hidden', !single);
      doneInput.max = totalInput.value;
      if (single) doneInput.value = Number(pctInput.value) >= 100 ? 1 : 0;
      chips.forEach(c => c.classList.toggle('btn-primary', c.dataset.pct === pctInput.value));
    };
    const finish = () => {
      if (stSel.value !== 'Completed') { stSel.value = 'Completed'; stSel.dispatchEvent(new Event('change')); }
    };
    chips.forEach(c => c.addEventListener('click', () => {
      pctInput.value = c.dataset.pct;
      if (c.dataset.pct === '100') finish();
      else if (stSel.value === 'Completed' || stSel.value === 'Idle') { stSel.value = 'Running'; stSel.dispatchEvent(new Event('change')); }
      sync();
    }));
    totalInput.addEventListener('input', sync);
    doneInput.addEventListener('change', () => { if (Number(doneInput.value) >= Number(totalInput.value)) finish(); });
    document.getElementById('lp-order').addEventListener('change', e => {
      const typed = e.target.value.trim().toLowerCase();
      const match = md.activeOrders.find(o => o.order_no.toLowerCase() === typed);
      totalInput.value = match?.quantity || 1;
      doneInput.value = 0;
      pctInput.value = 0;
      sync();
    });
    stSel.addEventListener('change', () => {
      const s = stSel.value;
      document.getElementById('lp-delay-wrap').classList.toggle('hidden', s !== 'Delayed' && s !== 'Maintenance');
      document.getElementById('lp-ready-wrap').classList.toggle('hidden', s !== 'Completed');
      if (s === 'Completed') { pctInput.value = 100; doneInput.value = totalInput.value; }
      if (s === 'Idle') { pctInput.value = 0; doneInput.value = 0; }
      sync();
    });
    sync();

    document.getElementById('log-progress-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const status = fd.get('status');
      const delayReason = fd.get('delay_reason') || '';
      if (status === 'Delayed' && !delayReason) {
        return showModalError('Please choose a Delay Reason before saving a Delayed status.');
      }
      try {
        await API.logProgress(m.id, {
          status,
          progress_pct: Number(fd.get('progress_pct')),
          pieces_total: Number(fd.get('pieces_total')),
          pieces_done: Number(fd.get('pieces_done')),
          employee_name: fd.get('employee_name'),
          order_no: fd.get('order_no'),
          current_task: fd.get('current_task'),
          delay_reason: delayReason,
          delay_notes: fd.get('delay_notes'),
          mark_order_ready: fd.get('mark_order_ready') === '1',
          ...actorPayload()
        });
        closeModal();
        toast(`Saved update for ${m.display_name}`);
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  function openNewOrderModal() {
    openModal({
      title: 'Create New Work Order',
      subtitle: 'Link customer order to machines & upcoming delivery dates',
      maxWidth: '540px',
      html: `
        <form id="new-order-form" class="form-grid">
          <div class="form-field">
            <label class="form-label">Order # (auto if blank)</label>
            <input name="order_no" class="input mono" placeholder="e.g. PW-2026-210" />
          </div>
          <div class="form-field">
            <label class="form-label">Product Type *</label>
            <select name="product_type" class="select">
              <option value="Powerpack">Powerpack</option>
              <option value="Cylinder">Cylinder</option>
              <option value="Manifold">Manifold</option>
              <option value="Spare/Other">Spare/Other</option>
            </select>
          </div>
          <div class="form-field full">
            <label class="form-label">Customer Name *</label>
            <input name="customer_name" class="input" required placeholder="e.g. Bharat Earthmovers" />
          </div>
          <div class="form-field full">
            <label class="form-label">Product Specification *</label>
            <input name="product_spec" class="input" required placeholder="e.g. 15 HP · 300L Powerpack or 80×45×600mm Cylinder" />
          </div>
          <div class="form-field">
            <label class="form-label">Quantity</label>
            <input name="quantity" type="number" min="1" value="1" class="input tabular" />
          </div>
          <div class="form-field">
            <label class="form-label">Due Date</label>
            <input name="due_date" type="date" class="input" required />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Create Order</button>
          </div>
        </form>
      `
    });
    const d = new Date(Date.now() + 7 * 86400000);
    document.querySelector('#new-order-form [name="due_date"]').value = d.toISOString().slice(0, 10);
    document.getElementById('new-order-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await API.createOrder(Object.fromEntries(fd.entries()));
        closeModal();
        toast(`Created order ${res.order.order_no}`);
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  async function openAddDispatchModal() {
    if (!state.dispatchData) state.dispatchData = await API.dispatch();
    const active = state.dispatchData.activeOrders;
    openModal({
      title: 'Add Unit to Ready to Dispatch',
      subtitle: 'Move a finished work order OR enter a completed Powerpack / Cylinder directly',
      maxWidth: '580px',
      html: `
        <form id="add-dispatch-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label">Option A: Move an Active Work Order</label>
            <select id="ad-existing" name="order_id" class="select">
              <option value="">— Or enter a new completed unit below —</option>
              ${active.map(o => `<option value="${o.id}">${esc(o.order_no)} · ${esc(o.customer_name)} — ${esc(o.product_type)} (${esc(o.product_spec)})</option>`).join('')}
            </select>
          </div>
          <div id="ad-new-fields" class="form-field full">
            <div class="form-grid">
              <div class="form-field">
                <label class="form-label">Product Type</label>
                <select name="product_type" class="select">
                  <option value="Powerpack">Powerpack</option>
                  <option value="Cylinder">Cylinder</option>
                </select>
              </div>
              <div class="form-field">
                <label class="form-label">Quantity</label>
                <input name="quantity" type="number" min="1" value="1" class="input tabular" />
              </div>
              <div class="form-field full">
                <label class="form-label">Customer Name</label>
                <input name="customer_name" class="input" placeholder="e.g. Kisan Agro Equipments" />
              </div>
              <div class="form-field full">
                <label class="form-label">Unit Specification</label>
                <input name="product_spec" class="input" placeholder="e.g. 10 HP · 200L Powerpack Unit" />
              </div>
            </div>
          </div>
          <div class="form-field full">
            <label class="form-label">QC / Test Notes</label>
            <input name="qc_notes" class="input" value="Passed pressure test & ready for dispatch" />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Add to Dispatch Queue</button>
          </div>
        </form>
      `
    });
    const exSel = document.getElementById('ad-existing');
    exSel.addEventListener('change', () => {
      document.getElementById('ad-new-fields').classList.toggle('hidden', Boolean(exSel.value));
    });
    document.getElementById('add-dispatch-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await API.addToDispatch({
          order_id: fd.get('order_id') || null,
          product_type: fd.get('product_type'),
          quantity: Number(fd.get('quantity')) || 1,
          customer_name: fd.get('customer_name'),
          product_spec: fd.get('product_spec'),
          qc_notes: fd.get('qc_notes')
        });
        closeModal();
        toast('Unit added to Ready to Dispatch queue');
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  function openConfirmDispatchModal(orderId) {
    openModal({
      title: 'Confirm Customer Dispatch',
      subtitle: 'Enter the delivery challan / transport reference to close this order',
      maxWidth: '480px',
      html: `
        <form id="confirm-dispatch-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="cd-ref">Challan / LR / Invoice # *</label>
            <input id="cd-ref" name="dispatch_ref" class="input mono" required placeholder="e.g. DC-8854" />
          </div>
          <div class="form-field full">
            <label class="form-label" for="cd-note">Final Dispatch / Packing Note</label>
            <input id="cd-note" name="qc_notes" class="input" placeholder="e.g. Loaded on tempo MH-12-AB-1234 with test cert" />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-success btn-lg" type="submit">✓ Confirm Dispatched</button>
          </div>
        </form>
      `
    });
    document.getElementById('confirm-dispatch-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const res = await API.confirmDispatch(orderId, {
          dispatch_ref: fd.get('dispatch_ref'),
          qc_notes: fd.get('qc_notes')
        });
        closeModal();
        toast(`Order ${res.order.order_no} marked Dispatched (${res.order.dispatch_ref})`);
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  function openMarkOrderedModal(variantId, suggestedQty) {
    openModal({
      title: 'Mark Purchase Order Placed',
      subtitle: 'Tracks pending vendor qty so you know what is already on the way',
      maxWidth: '440px',
      html: `
        <form id="mark-ordered-form" class="form-grid">
          <div class="form-field full">
            <label class="form-label" for="mo-qty">Quantity Ordered from Supplier (0 to clear)</label>
            <input id="mo-qty" name="ordered_qty" type="number" step="any" min="0" value="${suggestedQty}" class="input tabular" required />
          </div>
          <div class="form-field full modal-actions">
            <button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button>
            <button class="btn btn-primary" type="submit">Save PO Status</button>
          </div>
        </form>
      `
    });
    document.getElementById('mark-ordered-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const qty = Number(new FormData(e.target).get('ordered_qty')) || 0;
      try {
        await API.markOrdered(variantId, qty);
        closeModal();
        toast(qty > 0 ? `Marked ${qty} ordered from supplier` : 'Cleared pending PO flag');
        await loadAndRenderCurrent();
      } catch (err) {
        showModalError(err.message);
      }
    });
  }

  async function copyReorderList() {
    if (!state.reordersData || !state.reordersData.alerts.length) {
      return toast('No items in the reorder list.', 'warn');
    }
    const lines = [
      `PANWELL HYDRAULICS — REORDER LIST (${new Date().toLocaleDateString('en-IN')})`,
      '--------------------------------------------'
    ];
    state.reordersData.alerts.forEach((v, idx) => {
      lines.push(`${idx + 1}. ${v.item_name} — ${v.label} [${v.sku}]`);
      lines.push(`   Order: ${v.suggested_order_qty} ${v.unit} (On hand: ${v.qty_on_hand}, Min: ${v.reorder_threshold}) | Supplier: ${v.supplier || 'TBD'}`);
    });
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('Reorder list copied! Paste directly into WhatsApp or email.');
    } catch {
      openModal({
        title: 'Copy Reorder List',
        html: `<textarea class="textarea" rows="12" readonly>${esc(text)}</textarea><div class="modal-actions"><button class="btn btn-primary" data-action="close-modal">Done</button></div>`
      });
    }
  }

  // ---------- Event Delegation ----------
  document.addEventListener('click', async (e) => {
    const navBtn = e.target.closest('.nav-btn[data-route]');
    if (navBtn) return navigate(navBtn.dataset.route);

    const actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;

    try {
      if (action === 'go') await navigate(actionEl.dataset.route);
      else if (action === 'close-modal') closeModal();
      else if (action === 'open-receive-any') await openMoveStockModal(null, 'IN');
      else if (action === 'open-move') await openMoveStockModal(actionEl.dataset.id, actionEl.dataset.type || 'IN');
      else if (action === 'open-quick-add') await openQuickAddModal();
      else if (action === 'open-new-category') await openNewCategoryModal();
      else if (action === 'open-edit-variant') openEditVariantModal(actionEl.dataset.id);
      else if (action === 'toggle-reorder') {
        const flag = Number(actionEl.dataset.flag) === 1;
        await API.updateVariant(Number(actionEl.dataset.id), { needs_reorder_flag: flag });
        toast(flag ? 'Marked "Needs Reorder" — added to Reorder Alerts' : 'Removed manual reorder flag');
        await loadAndRenderCurrent();
      } else if (action === 'pick-cat') {
        state.inv.categoryId = actionEl.dataset.id;
        await loadAndRenderCurrent();
      } else if (action === 'inv-tab') {
        state.inv.tab = actionEl.dataset.tab;
        document.getElementById('main-content').innerHTML = renderInventory();
      } else if (action === 'machine-filter') {
        state.machineFilter = actionEl.dataset.status;
        document.getElementById('main-content').innerHTML = renderMachines();
      } else if (action === 'open-progress') await openLogProgressModal(actionEl.dataset.id);
      else if (action === 'open-new-order') openNewOrderModal();
      else if (action === 'rename-machine') openRenameModal(Number(actionEl.dataset.id));
      else if (action === 'received-range') {
        Object.assign(receivedFilter, { from: actionEl.dataset.from, to: actionEl.dataset.to });
        await showReceived();
      }
      else if (action === 'edit-steps') openStepsModal(actionEl.dataset.id);
      else if (action === 'open-add-dispatch') await openAddDispatchModal();
      else if (action === 'open-confirm-dispatch') openConfirmDispatchModal(Number(actionEl.dataset.id));
      else if (action === 'open-mark-ordered') openMarkOrderedModal(Number(actionEl.dataset.id), Number(actionEl.dataset.suggested));
      else if (action === 'copy-reorder-list') await copyReorderList();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Inventory search & filter listeners
  let searchTimer = null;
  document.addEventListener('input', (e) => {
    if (e.target.id === 'inv-search-input') {
      state.inv.q = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        const res = await API.inventory({ categoryId: state.inv.categoryId, status: state.inv.status, q: state.inv.q });
        state.inv.variants = res.variants;
        const pos = e.target.selectionStart;
        document.getElementById('main-content').innerHTML = renderInventory();
        const ni = document.getElementById('inv-search-input');
        if (ni) { ni.focus(); ni.setSelectionRange(pos, pos); }
      }, 180);
    }
  });

  document.addEventListener('change', async (e) => {
    if (e.target.classList.contains('received-filter')) {
      receivedFilter[e.target.name] = e.target.value;
      await showReceived();
    }
    if (e.target.id === 'inv-status-select') {
      state.inv.status = e.target.value;
      await loadAndRenderCurrent();
    }
  });

  // Header & Role switcher bindings
  document.getElementById('global-receive-btn').addEventListener('click', () => openMoveStockModal(null, 'IN'));
  document.getElementById('global-quickadd-btn').addEventListener('click', () => openQuickAddModal());
  document.getElementById('modal-close-btn').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', closeModal);
  document.getElementById('menu-open-btn').addEventListener('click', () => toggleSidebar(true));
  document.getElementById('sidebar-close-btn').addEventListener('click', () => toggleSidebar(false));
  document.getElementById('sidebar-backdrop').addEventListener('click', () => toggleSidebar(false));

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.getElementById('modal-root').classList.contains('hidden')) {
      closeModal();
    }
  });

  // manage.js signs the user in, then starts the app
  window.Panwell = {
    API, state, esc, fmtDate, toast, openModal, closeModal, showModalError, navigate,
    reload: loadAndRenderCurrent,
    start(user) {
      state.role = user.role;
      ROLE_META[user.role] = { ...ROLE_META[user.role], name: user.name };
      navigate(user.role === 'Supervisor' ? 'machines' : user.role === 'Storekeeper' ? 'inventory' : 'dashboard');
    }
  };
})();
