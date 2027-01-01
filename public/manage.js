'use strict';

// Sign-in, orders, editing and deleting, users and backup.
(function () {
  const P = window.Panwell;
  const { API, esc, toast, openModal, closeModal, showModalError } = P;
  const ROLES = ['Owner', 'Supervisor', 'Storekeeper'];
  let orderData = null;
  let userList = [];

  const field = (label, name, value = '', type = 'text', extra = 'required') =>
    `<label class="form-field"><span class="form-label">${label}</span><input class="input" type="${type}" name="${name}" value="${esc(value)}" ${extra} /></label>`;
  const choose = (label, name, options, value) =>
    `<label class="form-field"><span class="form-label">${label}</span><select class="select" name="${name}">${options.map(o => `<option ${o === value ? 'selected' : ''}>${o}</option>`).join('')}</select></label>`;
  const actions = '<div class="modal-actions"><button class="btn btn-secondary" type="button" data-action="close-modal">Cancel</button><button class="btn btn-primary" type="submit">Save</button></div>';

  // Opens a modal with a form; save() receives the typed values
  function formModal(title, inner, save, subtitle = '') {
    openModal({ title, subtitle, html: `<form class="stack-form">${inner}${actions}</form>` });
    const form = document.querySelector('#modal-body form');
    form.addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await save(Object.fromEntries(new FormData(form).entries()), form);
        closeModal();
        toast('Saved');
        await P.reload();
      } catch (err) {
        showModalError(err.message);
      }
    });
    return form;
  }

  // ---------- Orders ----------
  async function ordersScreen(main) {
    orderData = await API.send('GET', '/api/manage/orders');
    main.innerHTML = `
      <div class="toolbar"><div></div><button class="btn btn-primary" data-action="open-new-order" type="button">+ New Order</button></div>
      <section class="card"><div class="table-wrap"><table class="data-table">
        <thead><tr><th>Order</th><th>Customer</th><th>Product</th><th>Qty</th><th>Due</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${orderData.orders.length ? orderData.orders.map(o => `
          <tr>
            <td class="mono">${esc(o.order_no)}</td>
            <td><strong>${esc(o.customer_name)}</strong></td>
            <td>${esc(o.product_spec)}</td>
            <td>${o.quantity}</td>
            <td>${esc(P.fmtDate(o.due_date))}</td>
            <td>${esc(o.status)}</td>
            <td><div class="row-links">
              <button class="link-btn" data-action="order-edit" data-id="${o.id}" type="button">Edit</button>
              <button class="link-btn" data-action="order-materials" data-id="${o.id}" type="button">Materials (${o.materials.length})</button>
              <button class="link-btn danger owner-only" data-action="delete-order" data-id="${o.id}" type="button">Delete</button>
            </div></td>
          </tr>`).join('') : '<tr><td colspan="7"><div class="empty-state">No orders yet.</div></td></tr>'}
        </tbody>
      </table></div></section>`;
  }

  const findOrder = id => orderData.orders.find(o => o.id === Number(id));

  function editOrder(id) {
    const o = findOrder(id);
    formModal(`Edit ${o.order_no}`,
      field('Customer name', 'customer_name', o.customer_name) + field('Product', 'product_spec', o.product_spec) +
      field('Quantity', 'quantity', o.quantity, 'number', 'min="1" step="1" required') + field('Due date', 'due_date', o.due_date, 'date') +
      choose('Priority', 'priority', ['Normal', 'High', 'Urgent'], o.priority),
      values => API.send('PATCH', `/api/manage/orders/${o.id}`, values));
  }

  function editMaterials(id) {
    const o = findOrder(id);
    const row = (m = {}) => `
      <div class="material-row">
        <select class="select" name="variant_id" required aria-label="Material">
          <option value="">Material…</option>
          ${orderData.variants.map(v => `<option value="${v.id}" ${v.id === m.variant_id ? 'selected' : ''}>${esc(v.name)} (${v.qty_on_hand} ${esc(v.unit)} in stock)</option>`).join('')}
        </select>
        <input class="input" name="qty_needed" type="number" min="0.01" step="any" value="${m.qty_needed || ''}" placeholder="Qty" required aria-label="Quantity needed" />
        <button class="icon-btn" type="button" data-remove aria-label="Remove">✕</button>
      </div>`;
    const form = formModal(`Materials · ${o.order_no}`,
      `<div id="material-list">${(o.materials.length ? o.materials : [{}]).map(row).join('')}</div>
       <button class="btn btn-secondary" type="button" data-add>+ Add material</button>`,
      () => API.send('POST', `/api/manage/orders/${o.id}/materials`, {
        materials: [...document.querySelectorAll('.material-row')].map(r => ({
          variant_id: r.querySelector('select').value,
          qty_needed: r.querySelector('input').value
        }))
      }),
      'Total quantity needed for the whole order');
    form.addEventListener('click', e => {
      if (e.target.closest('[data-add]')) form.querySelector('#material-list').insertAdjacentHTML('beforeend', row());
      if (e.target.closest('[data-remove]')) e.target.closest('.material-row').remove();
    });
  }

  // ---------- Stock items ----------
  async function editItem(id) {
    const { variants } = await API.inventory();
    const v = variants.find(x => x.id === Number(id));
    formModal('Edit item',
      field('Item name (all sizes)', 'item_name', v.item_name) + field('Size / spec', 'label', v.label) +
      field('Supplier (all sizes)', 'supplier', v.supplier || '', 'text', '') + field('Location (all sizes)', 'location', v.location || '', 'text', ''),
      values => API.send('PATCH', `/api/manage/items/${v.id}`, values));
  }

  // ---------- Users and backup ----------
  async function usersScreen(main) {
    userList = (await API.send('GET', '/api/users')).users;
    main.innerHTML = `
      <div class="toolbar">
        <a class="btn btn-secondary" href="/api/backup" style="text-decoration:none">Download backup</a>
        <button class="btn btn-primary" data-action="user-add" type="button">+ Add user</button>
      </div>
      <section class="card"><div class="table-wrap"><table class="data-table">
        <thead><tr><th>Name</th><th>Email ID</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>${userList.map(u => `
          <tr>
            <td><strong>${esc(u.name)}</strong></td><td>${esc(u.username)}</td><td>${u.active === 2 ? `${u.role} (requested)` : u.role}</td>
            <td>${u.active === 2 ? '<strong>Waiting for approval</strong>' : u.active ? 'Active' : 'Blocked'}</td>
            <td><div class="row-links">
              <button class="link-btn" data-action="user-edit" data-id="${u.id}" type="button">${u.active === 2 ? 'Approve' : 'Edit'}</button>
              ${u.active === 2 ? `<button class="link-btn danger" data-action="delete-request" data-id="${u.id}" type="button">Reject</button>` : ''}
            </div></td>
          </tr>`).join('')}
        </tbody>
      </table></div></section>`;
  }

  const passwordExtra = 'minlength="8" autocomplete="new-password"';

  function addUser() {
    formModal('Add user',
      field('Full name', 'name') + field('Email ID', 'username', '', 'email') + choose('Role', 'role', ROLES, 'Supervisor') +
      field('Password (8 or more characters)', 'password', '', 'password', `required ${passwordExtra}`),
      values => API.send('POST', '/api/users', values));
  }

  function editUser(id) {
    const u = userList.find(x => x.id === Number(id));
    formModal(u.active === 2 ? `Approve ${u.username}? Choose a role` : `Edit ${u.username}`,
      field('Full name', 'name', u.name) + choose('Role', 'role', ROLES, u.role) +
      choose('Status', 'status', ['Active', 'Blocked'], u.active ? 'Active' : 'Blocked') +
      field('New password (leave empty to keep)', 'password', '', 'password', passwordExtra),
      async ({ status, ...values }) => {
        const res = await API.send('PATCH', `/api/users/${u.id}`, { ...values, active: status === 'Active' });
        if (res.signedOut) window.location.reload();
      });
  }

  // ---------- Buttons ----------
  const deletions = {
    'delete-order': ['/api/manage/orders/', 'Delete this order, its steps and materials? This cannot be undone.'],
    'delete-item': ['/api/manage/items/', 'Delete this item? This cannot be undone.'],
    'delete-request': ['/api/users/', 'Reject and remove this request?'],
    'delete-movement': ['/api/manage/movements/', 'Delete this entry? The stock quantity will be corrected.']
  };
  document.addEventListener('click', async e => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const { action, id } = el.dataset;
    try {
      if (action === 'order-edit') editOrder(id);
      else if (action === 'order-materials') editMaterials(id);
      else if (action === 'item-edit') await editItem(id);
      else if (action === 'user-add') addUser();
      else if (action === 'user-edit') editUser(id);
      else if (deletions[action] && window.confirm(deletions[action][1])) {
        await API.send('DELETE', deletions[action][0] + id);
        toast('Deleted');
        await P.reload();
      }
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  // Label table cells so phones can show each row as a card
  const main = document.getElementById('main-content');
  new MutationObserver(() => {
    main.querySelectorAll('table.data-table').forEach(table => {
      const heads = [...table.querySelectorAll('thead th')].map(th => th.textContent.trim());
      table.querySelectorAll('tbody tr').forEach(tr => [...tr.children].forEach((td, i) => { td.dataset.label = heads[i] || ''; }));
    });
  }).observe(main, { childList: true, subtree: true });

  P.screens = { orders: ordersScreen, users: usersScreen };

  // ---------- Sign in ----------
  // mode: 'login', 'register' (ask for access) or 'setup' (first owner)
  function showSignIn(me, mode = me.needsSetup ? 'setup' : 'login') {
    document.querySelector('.signin')?.remove();
    const creating = mode !== 'login';
    const intro = { setup: 'Create the owner account. This is done only once.', register: 'Create your account. The owner has to approve it.', login: 'Sign in to continue.' };
    const box = document.createElement('div');
    box.className = 'signin';
    box.innerHTML = `
      <form class="card stack-form">
        <h1>Panwell Hydraulics</h1>
        <p>${intro[mode]}</p>
        <div class="form-error hidden"></div>
        ${creating ? field('Your full name', 'name') : ''}
        ${field('Email ID', 'username', '', mode === 'login' ? 'text' : 'email', 'required autocomplete="username" autocapitalize="none"')}
        ${field(creating ? 'Password (8 or more characters)' : 'Password', 'password', '', 'password', creating ? `required ${passwordExtra}` : 'required autocomplete="current-password"')}
        ${mode === 'register' ? choose('Role', 'role', ['Supervisor', 'Storekeeper'], 'Supervisor') : ''}
        ${mode === 'setup' && me.needsCode ? field('Setup code (your APP_PASSWORD)', 'code', '', 'password') : ''}
        <button class="btn btn-primary btn-lg" type="submit">${creating ? 'Create account' : 'Sign in'}</button>
        ${mode === 'setup' ? '' : `<button class="link-btn" type="button" data-switch>${creating ? 'Back to sign in' : 'New here? Create account'}</button>`}
      </form>`;
    document.body.appendChild(box);
    box.querySelector('[data-switch]')?.addEventListener('click', () => showSignIn(me, creating ? 'login' : 'register'));
    box.querySelector('form').addEventListener('submit', async e => {
      e.preventDefault();
      try {
        await API.send('POST', `/api/auth/${mode}`, Object.fromEntries(new FormData(e.target).entries()));
        if (mode !== 'register') return window.location.reload();
        showSignIn(me, 'login');
        toast('Account created. Ask the owner to approve it.');
      } catch (err) {
        const error = box.querySelector('.form-error');
        error.textContent = err.message;
        error.classList.remove('hidden');
      }
    });
  }

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await API.send('POST', '/api/auth/logout', {});
    window.location.reload();
  });

  (async () => {
    const me = await API.send('GET', '/api/auth/me');
    if (!me.user) return showSignIn(me);
    document.body.dataset.role = me.user.role;
    document.getElementById('user-name').textContent = me.user.name;
    document.getElementById('user-role').textContent = me.user.role;
    P.start(me.user);
    if (me.user.role === 'Owner') {
      const waiting = (await API.send('GET', '/api/users')).users.filter(u => u.active === 2).length;
      if (waiting) toast(`${waiting} account request${waiting > 1 ? 's' : ''} waiting in Users & Backup`, 'warn');
    }
  })();
})();
