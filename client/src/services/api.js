import { authService, API_BASE } from './auth';

async function request(path, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${authService.getToken()}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(`${API_BASE}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error('Cannot reach the SupplySync server. Is it running?');
  }

  if (res.status === 401) {
    // Expired or invalid session: start over at the login page.
    authService.logout();
    if (window.location.pathname !== '/login') window.location.assign('/login');
    throw new Error('Session expired, please log in again');
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const api = {
  // Dashboard
  getDashboard: () => request('/dashboard'),

  // Products
  getProducts: () => request('/products'),
  addProduct: (product) => request('/products', { method: 'POST', body: product }),
  updateProduct: (id, updates) => request(`/products/${id}`, { method: 'PUT', body: updates }),
  deleteProduct: (id) => request(`/products/${id}`, { method: 'DELETE' }),
  recordMovement: (id, movement) => request(`/products/${id}/movements`, { method: 'POST', body: movement }),

  // Suppliers
  getSuppliers: () => request('/suppliers'),
  addSupplier: (supplier) => request('/suppliers', { method: 'POST', body: supplier }),
  updateSupplier: (id, updates) => request(`/suppliers/${id}`, { method: 'PUT', body: updates }),

  // Purchase orders
  getPurchaseOrders: (params = {}) => request(`/purchase-orders?${new URLSearchParams(params)}`),
  createPurchaseOrder: (order) => request('/purchase-orders', { method: 'POST', body: order }),
  receivePurchaseOrder: (id) => request(`/purchase-orders/${id}/receive`, { method: 'PATCH' }),

  // Alerts
  getAlerts: () => request('/alerts'),
  markAlertRead: (id) => request(`/alerts/${id}/read`, { method: 'PATCH' }),

  // Analytics & forecasting
  getAnalytics: () => request('/analytics'),
  getForecast: (productId) => request(`/forecasts/${productId}`),
  runForecasts: () => request('/forecasts/run', { method: 'POST' }),
};
