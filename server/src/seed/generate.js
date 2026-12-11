// Deterministic two-year inventory simulation.
//
// Demand per product = base × trend × category season × weekday pattern, with Poisson noise
// and rare spikes. A reorder-point policy places purchase orders; each supplier delivers on
// time with probability equal to its reliability, otherwise 1–4 days late. The final weeks
// are steered so each product ends in the stock state the catalogue describes (out / low /
// overstock / in-stock), which mirrors real causes: held shipments, over-ordering.

const DAY_MS = 86_400_000;

// Month multipliers (Jan..Dec) per category.
const SEASONALITY = {
  Electronics: [0.9, 0.92, 0.98, 1, 1, 0.97, 0.95, 1, 1.05, 1.2, 1.28, 1.22],
  'Raw Materials': [1.05, 1.08, 1.18, 1, 0.98, 0.95, 0.88, 0.86, 0.95, 1.02, 1.04, 1.01],
  Packaging: [0.85, 0.88, 0.92, 0.95, 0.97, 0.98, 1, 1.08, 1.3, 1.45, 1.38, 1.05],
  Chemicals: [1, 1.02, 1.04, 1.03, 1, 0.97, 0.95, 0.96, 0.99, 1.02, 1.03, 0.99],
  Textiles: [0.95, 0.97, 1, 1, 0.92, 0.82, 0.78, 0.82, 1, 1.18, 1.25, 1.2],
  'Food & Beverage': [0.88, 0.92, 1.05, 1.25, 1.38, 1.32, 1.1, 1, 0.95, 0.98, 0.95, 0.9],
};
const WEEKDAY = [0.4, 1.12, 1.12, 1.1, 1.1, 1.08, 0.85]; // Sun..Sat

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(s) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

function poisson(lambda, rng) {
  if (lambda <= 0) return 0;
  if (lambda > 30) {
    const u = 1 - rng();
    const v = rng();
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    return Math.max(0, Math.round(lambda + z * Math.sqrt(lambda)));
  }
  const limit = Math.exp(-lambda);
  let k = 0;
  let p = rng();
  while (p > limit) {
    k += 1;
    p *= rng();
  }
  return k;
}

export const baseDemand = (product) => product.maxStock / 45;

function generatedDemand(product, rng) {
  const base = baseDemand(product);
  const growth = -0.1 + rng() * 0.4; // yearly trend between -10% and +30%
  const season = SEASONALITY[product.category] ?? new Array(12).fill(1);
  return (dayIndex, date, days) => {
    const trend = 1 + growth * ((dayIndex - days) / 365);
    const spike = rng() < 0.015 ? 1.8 + rng() : 1;
    const lambda = base * trend * season[date.getUTCMonth()] * WEEKDAY[date.getUTCDay()] * spike;
    return poisson(lambda, rng);
  };
}

/**
 * @returns {{ movements, purchaseOrders, initialQuantities, finalQuantities, lastRestocked }}
 *   movements: { productIndex, type: 'in'|'out'|'adjust', quantity, unfulfilled, date, reference }
 *   purchaseOrders: { productIndex, supplierRef, quantity, orderedAt, expectedAt, receivedAt, status }
 */
export function generateHistory({ products, suppliers, endDate, days = 730, seed = 42, demand }) {
  const end = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
  const start = new Date(end.getTime() - (days - 1) * DAY_MS);
  const supplierByRef = new Map(suppliers.map((s) => [s.ref, s]));

  const movements = [];
  const purchaseOrders = [];
  const initialQuantities = [];
  const finalQuantities = [];
  const lastRestocked = [];

  products.forEach((product, productIndex) => {
    const rng = mulberry32(seed ^ hashString(product.sku));
    const supplier = supplierByRef.get(product.supplierRef);
    const quotedLead = supplier?.quotedLeadDays ?? 5;
    const reliability = (supplier?.simReliability ?? 90) / 100;
    const demandFor = demand ? (d) => Math.max(0, Math.round(demand(productIndex, d))) : generatedDemand(product, rng);
    const base = baseDemand(product);
    const reorderPoint = product.minStock + Math.ceil(base * quotedLead);

    let stock = Math.round(product.maxStock * 0.6);
    initialQuantities.push(stock);
    let restocked = null;
    const open = []; // { po, arrivalDay }

    for (let d = 0; d < days; d += 1) {
      const date = new Date(start.getTime() + d * DAY_MS);
      const remaining = days - d;
      const scenario = product.scenario;
      const holdDeliveries = (scenario === 'out' && remaining <= 60) || (scenario === 'low' && remaining <= 30);

      // 1. Deliveries arriving today.
      for (let i = open.length - 1; i >= 0; i -= 1) {
        const { po, arrivalDay } = open[i];
        if (arrivalDay !== d) continue;
        if (holdDeliveries && !po.expedited) {
          open[i].arrivalDay = Infinity; // shipment held up; stays open and overdue
          continue;
        }
        open.splice(i, 1);
        po.receivedAt = date;
        po.status = 'received';
        stock += po.quantity;
        restocked = date;
        movements.push({ productIndex, type: 'in', quantity: po.quantity, unfulfilled: 0, date, reference: 'PO' });
      }

      // 2. Demand.
      const wanted = demandFor(d, date, days);
      if (wanted > 0) {
        const shipped = Math.min(stock, wanted);
        stock -= shipped;
        movements.push({ productIndex, type: 'out', quantity: shipped, unfulfilled: wanted - shipped, date, reference: null });
      }

      // 3. Monthly cycle count: small corrections.
      if (date.getUTCDate() === 1 && stock > 0 && rng() < 0.5) {
        const delta = Math.max(-stock, Math.round((rng() - 0.55) * Math.max(2, stock * 0.03)));
        if (delta !== 0) {
          stock += delta;
          movements.push({ productIndex, type: 'adjust', quantity: delta, unfulfilled: 0, date, reference: 'Cycle count' });
        }
      }

      // 4. Replenishment.
      const onOrder = open.reduce((s, o) => s + o.po.quantity, 0);
      const place = (quantity, leadDays, expedited = false) => {
        const onTime = rng() < reliability;
        const actualLead = onTime ? Math.max(1, leadDays - (rng() < 0.3 ? 1 : 0)) : leadDays + 1 + Math.floor(rng() * 4);
        const po = {
          productIndex,
          supplierRef: product.supplierRef,
          quantity,
          orderedAt: date,
          expectedAt: new Date(date.getTime() + leadDays * DAY_MS),
          receivedAt: null,
          status: 'open',
          expedited,
        };
        purchaseOrders.push(po);
        open.push({ po, arrivalDay: d + actualLead });
      };

      if (scenario === 'out' && remaining <= 60) continue; // ordering frozen (budget hold)
      if (scenario === 'low' && remaining <= 30) {
        // Small expedited top-ups only, so stock hovers under the minimum.
        if (stock <= product.minStock * 0.4 && !open.some((o) => o.po.expedited && o.arrivalDay !== Infinity)) {
          place(Math.max(1, Math.round(product.minStock * 0.5)), 1, true);
        }
        continue;
      }
      if (scenario === 'overstock' && remaining === 4) {
        place(Math.max(1, product.maxStock - stock - onOrder), 1, true); // over-ordered ahead of a forecast peak
        continue;
      }
      if (stock + onOrder <= reorderPoint) {
        place(Math.max(product.minStock, product.maxStock - stock - onOrder), quotedLead);
      }
    }

    finalQuantities.push(stock);
    lastRestocked.push(restocked);
  });

  for (const po of purchaseOrders) delete po.expedited;
  return { movements, purchaseOrders, initialQuantities, finalQuantities, lastRestocked };
}
