// Every number the dashboards show, computed from stored movements, orders and forecasts.
import Product, { CATEGORIES, stockStatus } from '../models/Product.js';
import StockMovement from '../models/StockMovement.js';
import PurchaseOrder from '../models/PurchaseOrder.js';
import Forecast from '../models/Forecast.js';
import Alert from '../models/Alert.js';

const DAY_MS = 86_400_000;
const CATEGORY_COLORS = {
  Electronics: '#6366f1',
  'Raw Materials': '#8b5cf6',
  Packaging: '#06b6d4',
  Chemicals: '#10b981',
  Textiles: '#f59e0b',
  'Food & Beverage': '#ef4444',
};

const round1 = (n) => Math.round(n * 10) / 10;
const monthKey = (d) => d.toISOString().slice(0, 7);
const monthLabel = (d) => d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
const monthStart = (now, offset) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
const daysInMonth = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
const utcDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

// Net stock change (in + adjust − out) per product and month since `start`.
async function monthlyMovementTotals(start) {
  return StockMovement.aggregate([
    { $match: { date: { $gte: start } } },
    {
      $group: {
        _id: { product: '$product', month: { $dateToString: { format: '%Y-%m', date: '$date' } }, type: '$type' },
        quantity: { $sum: '$quantity' },
      },
    },
  ]);
}

export async function monthlyTrends(now = new Date()) {
  const months = Array.from({ length: 12 }, (_, i) => monthStart(now, i - 11));
  const keys = months.map(monthKey);
  const [rows, products] = await Promise.all([monthlyMovementTotals(months[0]), Product.find({}, { quantity: 1 }).lean()]);

  const inbound = new Array(12).fill(0);
  const outbound = new Array(12).fill(0);
  const net = new Array(12).fill(0);
  for (const r of rows) {
    const i = keys.indexOf(r._id.month);
    if (i < 0) continue;
    if (r._id.type === 'in') inbound[i] += r.quantity;
    if (r._id.type === 'out') outbound[i] += r.quantity;
    net[i] += r._id.type === 'out' ? -r.quantity : r.quantity;
  }

  // Walk back from today's stock: end of month i = end of month i+1 − net change during month i+1.
  const stockLevel = new Array(12).fill(0);
  stockLevel[11] = products.reduce((s, p) => s + p.quantity, 0);
  for (let i = 10; i >= 0; i -= 1) stockLevel[i] = stockLevel[i + 1] - net[i + 1];

  return { labels: months.map(monthLabel), inbound, outbound, stockLevel };
}

export async function categoryBreakdown() {
  const rows = await Product.aggregate([
    { $group: { _id: '$category', value: { $sum: { $multiply: ['$quantity', '$price'] } } } },
  ]);
  const total = rows.reduce((s, r) => s + r.value, 0);
  if (!total) return [];
  // Largest-remainder rounding so the percentages add up to exactly 100.
  const shares = rows.map((r) => ({ category: r._id, exact: (r.value / total) * 100 }));
  shares.forEach((s) => { s.value = Math.floor(s.exact); });
  let left = 100 - shares.reduce((s, x) => s + x.value, 0);
  [...shares].sort((a, b) => (b.exact - b.value) - (a.exact - a.value)).forEach((s) => {
    if (left > 0) { s.value += 1; left -= 1; }
  });
  return shares
    .sort((a, b) => b.value - a.value)
    .map(({ category, value }) => ({ category, value, color: CATEGORY_COLORS[category] ?? '#a1a1aa' }));
}

export async function topMovingProducts(now = new Date(), limit = 10) {
  const rows = await StockMovement.aggregate([
    { $match: { type: 'out', date: { $gte: new Date(now.getTime() - 30 * DAY_MS), $lte: now } } },
    { $group: { _id: '$product', shipped: { $sum: '$quantity' } } },
    { $sort: { shipped: -1 } },
    { $limit: limit },
    { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'product' } },
    { $unwind: '$product' },
  ]);
  const max = rows[0]?.shipped || 1;
  return rows.map((r) => ({ name: r.product.name, category: r.product.category, velocity: Math.round((r.shipped / max) * 100) }));
}

export async function turnoverByCategory(now = new Date()) {
  const months = Array.from({ length: 12 }, (_, i) => monthStart(now, i - 11));
  const keys = months.map(monthKey);
  const yearAgo = new Date(now.getTime() - 365 * DAY_MS);
  const [rows, products, cogsRows] = await Promise.all([
    monthlyMovementTotals(months[0]),
    Product.find({}, { quantity: 1, price: 1, category: 1 }).lean(),
    StockMovement.aggregate([
      { $match: { type: 'out', date: { $gte: yearAgo, $lte: now } } },
      { $group: { _id: '$product', shipped: { $sum: '$quantity' } } },
    ]),
  ]);

  const netByProduct = new Map();
  for (const r of rows) {
    const i = keys.indexOf(r._id.month);
    if (i < 0) continue;
    const pid = String(r._id.product);
    if (!netByProduct.has(pid)) netByProduct.set(pid, new Array(12).fill(0));
    netByProduct.get(pid)[i] += r._id.type === 'out' ? -r.quantity : r.quantity;
  }
  const shippedByProduct = new Map(cogsRows.map((r) => [String(r._id), r.shipped]));

  const cogs = {};
  const inventory = {};
  for (const p of products) {
    const net = netByProduct.get(String(p._id)) ?? new Array(12).fill(0);
    let level = p.quantity;
    let sum = level;
    for (let i = 11; i >= 1; i -= 1) {
      level -= net[i];
      sum += level;
    }
    inventory[p.category] = (inventory[p.category] ?? 0) + (sum / 12) * p.price;
    cogs[p.category] = (cogs[p.category] ?? 0) + (shippedByProduct.get(String(p._id)) ?? 0) * p.price;
  }

  const labels = CATEGORIES.filter((c) => inventory[c] > 0);
  return { labels, rates: labels.map((c) => round1(cogs[c] / inventory[c])) };
}

export async function operationalKPIs(now = new Date()) {
  const since = new Date(now.getTime() - 90 * DAY_MS);
  const [totals, lostDays, orders, capacity] = await Promise.all([
    StockMovement.aggregate([
      { $match: { date: { $gte: since, $lte: now } } },
      { $group: { _id: '$type', quantity: { $sum: { $abs: '$quantity' } }, lost: { $sum: '$unfulfilled' } } },
    ]),
    StockMovement.find({ type: 'out', unfulfilled: { $gt: 0 }, date: { $gte: since, $lte: now } }, { product: 1, date: 1 })
      .sort({ product: 1, date: 1 })
      .lean(),
    PurchaseOrder.find({ status: 'received', receivedAt: { $gte: since, $lte: now } }, { orderedAt: 1, expectedAt: 1, receivedAt: 1 }).lean(),
    Product.aggregate([{ $group: { _id: null, qty: { $sum: '$quantity' }, max: { $sum: '$maxStock' } } }]),
  ]);

  const byType = Object.fromEntries(totals.map((t) => [t._id, t]));
  const shipped = byType.out?.quantity ?? 0;
  const lost = byType.out?.lost ?? 0;
  const moved = shipped + (byType.in?.quantity ?? 0);
  const adjusted = byType.adjust?.quantity ?? 0;

  // A stockout event starts on a day with lost demand that did not follow another such day.
  let events = 0;
  let prev = null;
  for (const m of lostDays) {
    const day = utcDay(m.date).getTime();
    if (!prev || String(prev.product) !== String(m.product) || day - prev.day > DAY_MS) events += 1;
    prev = { product: m.product, day };
  }

  const leads = orders.map((o) => (o.receivedAt - o.orderedAt) / DAY_MS);
  const onTime = orders.filter((o) => o.receivedAt <= o.expectedAt).length;
  const cap = capacity[0];

  return {
    fillRate: shipped + lost ? round1((shipped / (shipped + lost)) * 100) : 100,
    stockoutFrequency: round1(events / 3),
    avgLeadTime: leads.length ? round1(leads.reduce((s, d) => s + d, 0) / leads.length) : 0,
    inventoryAccuracy: moved ? round1(Math.max(0, 100 * (1 - adjusted / moved))) : 100,
    orderFulfillment: orders.length ? round1((onTime / orders.length) * 100) : 100,
    warehouseUtilization: cap?.max ? round1((cap.qty / cap.max) * 100) : 0,
  };
}

// Six past months of actual demand next to the model's predictions, then six months ahead.
export async function demandForecast(now = new Date()) {
  const months = Array.from({ length: 12 }, (_, i) => monthStart(now, i - 6));
  const keys = months.map(monthKey);
  const currentKey = keys[6];
  const today = utcDay(now);

  const [actualRows, forecasts] = await Promise.all([
    StockMovement.aggregate([
      { $match: { type: 'out', date: { $gte: months[0], $lt: today } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$date' } }, units: { $sum: { $add: ['$quantity', '$unfulfilled'] } } } },
    ]),
    Forecast.find({}, { horizon: 1, backtest: 1 }).lean(),
  ]);
  const actualByMonth = new Map(actualRows.map((r) => [r._id, r.units]));

  const predictedSum = new Map();
  const coveredDays = new Map(); // month -> Set of covered days, to only plot fully forecast months
  const add = (point) => {
    const key = monthKey(point.date);
    predictedSum.set(key, (predictedSum.get(key) ?? 0) + point.predicted);
    if (!coveredDays.has(key)) coveredDays.set(key, new Set());
    coveredDays.get(key).add(point.date.getUTCDate());
  };
  forecasts.forEach((f) => { f.backtest.forEach(add); f.horizon.forEach(add); });

  const fullyCovered = (key, month, fromDay = 1) => {
    const days = coveredDays.get(key);
    if (!days) return false;
    for (let d = fromDay; d <= daysInMonth(month); d += 1) if (!days.has(d)) return false;
    return true;
  };

  const actual = keys.map((k, i) => (i < 6 ? Math.round(actualByMonth.get(k) ?? 0) : null));
  const predicted = keys.map((k, i) => {
    if (k === currentKey) {
      // Current month: what has already happened plus the forecast for the remaining days.
      if (!fullyCovered(k, months[i], today.getUTCDate())) return null;
      return Math.round((actualByMonth.get(k) ?? 0) + (predictedSum.get(k) ?? 0));
    }
    return fullyCovered(k, months[i]) ? Math.round(predictedSum.get(k)) : null;
  });

  return { labels: months.map(monthLabel), actual, predicted };
}

export async function dashboardSummary(now = new Date()) {
  const [products, recentAlerts, topMoving, breakdown, trends] = await Promise.all([
    Product.find({}, { quantity: 1, minStock: 1, maxStock: 1, price: 1 }).lean(),
    Alert.find({ resolvedAt: null }).sort({ timestamp: -1 }).limit(5),
    topMovingProducts(now),
    categoryBreakdown(),
    monthlyTrends(now),
  ]);
  const count = (status) => products.filter((p) => stockStatus(p.quantity, p.minStock, p.maxStock) === status).length;
  return {
    totalProducts: products.length,
    lowStock: count('low'),
    outOfStock: count('out'),
    overstock: count('overstock'),
    totalValue: products.reduce((s, p) => s + p.quantity * p.price, 0),
    recentAlerts: recentAlerts.map((a) => a.toJSON()),
    topMoving,
    categoryBreakdown: breakdown,
    monthlyTrends: trends,
  };
}

export async function analyticsSummary(now = new Date()) {
  const [trends, breakdown, forecast, top, turnover, kpis] = await Promise.all([
    monthlyTrends(now),
    categoryBreakdown(),
    demandForecast(now),
    topMovingProducts(now),
    turnoverByCategory(now),
    operationalKPIs(now),
  ]);
  return {
    monthlyTrends: trends,
    categoryBreakdown: breakdown,
    demandForecast: forecast,
    topMovingProducts: top,
    turnoverByCategory: turnover,
    operationalKPIs: kpis,
  };
}
