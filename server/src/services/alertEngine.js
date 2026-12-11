import Product from '../models/Product.js';
import Supplier from '../models/Supplier.js';
import Forecast from '../models/Forecast.js';
import Alert from '../models/Alert.js';

const DEFAULT_LEAD_DAYS = 5;
const COVER_TARGET_DAYS = 30; // reorder enough to last the lead time plus a month
const SEVERITY_RANK = { info: 0, warning: 1, critical: 2 };

const round1 = (n) => Math.round(n * 10) / 10;
const fmtDate = (d) => d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });

function leadDaysFor(supplier) {
  if (!supplier) return DEFAULT_LEAD_DAYS;
  return supplier.metrics?.totalOrders ? supplier.metrics.avgLeadDays : supplier.quotedLeadDays ?? DEFAULT_LEAD_DAYS;
}

function productConditions(product, supplier, forecast, now) {
  const out = [];
  const pid = String(product._id);
  const avg = forecast?.avgDailyDemand ?? 0;
  const recent = forecast?.recentDailyDemand ?? 0;
  const lead = leadDaysFor(supplier);
  const supplierName = supplier?.name ?? 'your supplier';
  const qty = product.quantity;
  const cover = avg > 0 ? qty / avg : Infinity;
  const orderQty = Math.max(1, Math.min(product.maxStock - qty, Math.ceil(avg * (lead + COVER_TARGET_DAYS)) - qty));

  if (qty === 0) {
    out.push({
      key: `stockout:${pid}`,
      type: 'stockout',
      severity: 'critical',
      title: `${product.name} — Out of Stock`,
      description: avg > 0
        ? `No units left while forecast demand is ${round1(avg)} units/day. Orders are going unfilled.`
        : 'No units left in stock.',
      recommendation: `Expedite an order of ${Math.max(orderQty, product.minStock)} units from ${supplierName}.`,
    });
  } else if (cover < lead || qty <= product.minStock || cover < lead + 7) {
    const critical = cover < lead;
    const stockoutDate = Number.isFinite(cover) ? new Date(now.getTime() + cover * 86_400_000) : null;
    out.push({
      key: `restock:${pid}`,
      type: 'restock',
      severity: critical ? 'critical' : 'warning',
      title: critical ? `Restock ${product.name} now` : `${product.name} running low`,
      description: Number.isFinite(cover)
        ? `${qty} units cover about ${round1(cover)} days of forecast demand (${round1(avg)}/day). ${supplierName} takes about ${round1(lead)} days to deliver${stockoutDate ? `, so stock may run out around ${fmtDate(stockoutDate)}` : ''}.`
        : `${qty} units on hand is at or below the minimum of ${product.minStock}.`,
      recommendation: `Order ${orderQty} units from ${supplierName}${critical ? ' today' : ' this week'}.`,
    });
  }

  if (qty >= product.maxStock * 0.9 && cover > 60) {
    out.push({
      key: `overstock:${pid}`,
      type: 'overstock',
      severity: 'info',
      title: `${product.name} overstocked`,
      description: Number.isFinite(cover)
        ? `${qty} of ${product.maxStock} capacity on hand, about ${Math.round(cover)} days of forecast demand.`
        : `${qty} of ${product.maxStock} capacity on hand with no forecast demand.`,
      recommendation: 'Defer the next purchase order or transfer stock to another warehouse.',
    });
  }

  if (recent > 0 && avg >= recent * 1.25) {
    const pct = Math.round((avg / recent - 1) * 100);
    out.push({
      key: `demand:${pid}`,
      type: 'demand',
      severity: 'info',
      title: `${product.name} demand trending up`,
      description: `Forecast ${round1(avg)} units/day for the next 30 days vs ${round1(recent)}/day over the last 30 (+${pct}%).`,
      recommendation: `Raise safety stock from ${product.minStock} to ${Math.ceil(product.minStock * (avg / recent))} units.`,
    });
  }

  return out.map((c) => ({ ...c, product: product._id, supplier: supplier?._id ?? null }));
}

function supplierConditions(supplier) {
  const m = supplier.metrics ?? {};
  if (!m.totalOrders || m.deliveryReliability >= 85) return [];
  return [{
    key: `supplier:${supplier._id}`,
    type: 'supplier',
    severity: 'warning',
    title: `${supplier.name} delivery reliability at ${m.deliveryReliability}%`,
    description: `${m.onTimeDelivery} of ${m.totalOrders} orders arrived on time; average lead time ${m.avgLeadDays} days.`,
    recommendation: 'Review the supplier and qualify a backup for its products.',
    product: null,
    supplier: supplier._id,
  }];
}

/**
 * Re-derives alerts from current stock, forecasts and supplier metrics.
 * Upserts by condition key (no duplicates), keeps read state, reopens recurring conditions
 * and resolves alerts whose condition no longer holds.
 */
export async function runAlertEngine(now = new Date()) {
  const [products, suppliers, forecasts, existing] = await Promise.all([
    Product.find().lean(),
    Supplier.find().lean(),
    Forecast.find({}, { product: 1, avgDailyDemand: 1, recentDailyDemand: 1 }).lean(),
    Alert.find().lean(),
  ]);
  const supplierById = new Map(suppliers.map((s) => [String(s._id), s]));
  const forecastByProduct = new Map(forecasts.map((f) => [String(f.product), f]));
  const existingByKey = new Map(existing.map((a) => [a.key, a]));

  const conditions = [
    ...products.flatMap((p) => productConditions(p, supplierById.get(String(p.supplier)), forecastByProduct.get(String(p._id)), now)),
    ...suppliers.flatMap(supplierConditions),
  ];

  let created = 0;
  const ops = conditions.map((c) => {
    const prev = existingByKey.get(c.key);
    if (!prev) {
      created += 1;
      // Upsert by key: a concurrent run that inserted the same alert first just updates it.
      return { updateOne: { filter: { key: c.key }, update: { $set: { ...c, resolvedAt: null }, $setOnInsert: { isRead: false, timestamp: now } }, upsert: true } };
    }
    const reopened = prev.resolvedAt !== null;
    const escalated = SEVERITY_RANK[c.severity] > SEVERITY_RANK[prev.severity];
    const set = { ...c, resolvedAt: null };
    if (reopened || escalated) Object.assign(set, { isRead: false, timestamp: now });
    if (reopened) created += 1;
    return { updateOne: { filter: { _id: prev._id }, update: { $set: set } } };
  });

  const activeKeys = new Set(conditions.map((c) => c.key));
  const stale = existing.filter((a) => a.resolvedAt === null && !activeKeys.has(a.key)).map((a) => a._id);
  if (stale.length) ops.push({ updateMany: { filter: { _id: { $in: stale } }, update: { $set: { resolvedAt: now } } } });
  if (ops.length) await Alert.bulkWrite(ops, { ordered: false });

  return { created, resolved: stale.length, active: conditions.length };
}

/** For routes whose own write already succeeded: a failed refresh is logged, never reported as the request failing. */
export async function refreshAlerts(log = console.error) {
  try {
    return await runAlertEngine();
  } catch (err) {
    log('Alert refresh failed:', err.message);
    return null;
  }
}
