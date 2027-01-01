'use strict';

window.PanwellAPI = (function () {
  async function request(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    if (res.status === 401 && !url.startsWith('/api/auth/')) window.location.reload();
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || 'Unexpected server response' };
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  return {
    send: (method, url, payload) => request(url, { method, body: payload && JSON.stringify(payload) }),
    bootstrap: () => request('/api/bootstrap'),
    dashboard: () => request('/api/dashboard'),
    categories: () => request('/api/categories'),
    createCategory: (payload) => request('/api/categories', { method: 'POST', body: JSON.stringify(payload) }),
    inventory: (params = {}) => {
      const sp = new URLSearchParams();
      if (params.categoryId) sp.set('categoryId', params.categoryId);
      if (params.status) sp.set('status', params.status);
      if (params.q) sp.set('q', params.q);
      return request(`/api/inventory?${sp.toString()}`);
    },
    quickAdd: (payload) => request('/api/inventory/quick-add', { method: 'POST', body: JSON.stringify(payload) }),
    moveStock: (variantId, payload) => request(`/api/inventory/variants/${variantId}/move`, { method: 'POST', body: JSON.stringify(payload) }),
    updateVariant: (variantId, payload) => request(`/api/inventory/variants/${variantId}`, { method: 'PATCH', body: JSON.stringify(payload) }),
    received: (params) => request(`/api/received?${new URLSearchParams(params)}`),
    movements: () => request('/api/movements?limit=80'),
    machines: () => request('/api/machines'),
    renameMachine: (machineId, name) => request(`/api/machines/${machineId}`, { method: 'PATCH', body: JSON.stringify({ display_name: name }) }),
    logProgress: (machineId, payload) => request(`/api/machines/${machineId}/progress`, { method: 'POST', body: JSON.stringify(payload) }),
    dispatch: () => request('/api/dispatch'),
    addToDispatch: (payload) => request('/api/dispatch', { method: 'POST', body: JSON.stringify(payload) }),
    confirmDispatch: (orderId, payload) => request(`/api/dispatch/${orderId}/confirm`, { method: 'POST', body: JSON.stringify(payload) }),
    reorders: () => request('/api/reorders'),
    markOrdered: (variantId, orderedQty) => request(`/api/reorders/${variantId}/mark-ordered`, { method: 'POST', body: JSON.stringify({ ordered_qty: orderedQty }) }),
    tracking: () => request('/api/order-tracking'),
    saveSteps: (orderId, steps) => request(`/api/order-tracking/${orderId}`, { method: 'POST', body: JSON.stringify({ steps }) }),
    createOrder: (payload) => request('/api/orders', { method: 'POST', body: JSON.stringify(payload) })
  };
})();
