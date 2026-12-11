import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app, loginAs, makeProduct, makeSupplier } from './helpers.js';
import StockMovement from '../src/models/StockMovement.js';
import PurchaseOrder from '../src/models/PurchaseOrder.js';
import Forecast from '../src/models/Forecast.js';
import { monthlyTrends, categoryBreakdown, operationalKPIs, demandForecast, topMovingProducts } from '../src/services/analytics.js';

const now = new Date('2026-12-11T12:00:00Z');
const at = (iso) => new Date(`${iso}T08:00:00Z`);

describe('analytics', () => {
  it('monthly trends sum in and out movements per month', async () => {
    const p = await makeProduct({ quantity: 50 });
    await StockMovement.insertMany([
      { product: p._id, type: 'in', quantity: 30, date: at('2026-11-05') },
      { product: p._id, type: 'out', quantity: 10, date: at('2026-11-20') },
      { product: p._id, type: 'out', quantity: 5, date: at('2026-12-02') },
    ]);
    const t = await monthlyTrends(now);
    expect(t.labels).toHaveLength(12);
    expect(t.labels.at(-1)).toBe('Dec');
    expect(t.labels.at(-2)).toBe('Nov');
    expect(t.inbound.at(-2)).toBe(30);
    expect(t.outbound.at(-2)).toBe(10);
    expect(t.outbound.at(-1)).toBe(5);
    expect(t.stockLevel.at(-1)).toBe(50); // current
    expect(t.stockLevel.at(-2)).toBe(55); // end of Nov = 50 + 5 shipped in Dec
    expect(t.stockLevel.at(-3)).toBe(35); // end of Oct = 55 − 30 in + 10 out
  });

  it('category breakdown percentages sum to 100', async () => {
    await makeProduct({ category: 'Electronics', quantity: 10, price: 100 });
    await makeProduct({ category: 'Chemicals', quantity: 10, price: 100 });
    await makeProduct({ category: 'Textiles', quantity: 10, price: 100 });
    const b = await categoryBreakdown();
    expect(b.reduce((s, c) => s + c.value, 0)).toBe(100);
    expect(b.every((c) => typeof c.color === 'string')).toBe(true);
  });

  it('fill rate reflects unfulfilled demand', async () => {
    const p = await makeProduct();
    await StockMovement.create({ product: p._id, type: 'out', quantity: 90, unfulfilled: 10, date: at('2026-12-01') });
    const k = await operationalKPIs(now);
    expect(k.fillRate).toBe(90);
  });

  it('lead time and on-time rate come from recently received orders', async () => {
    const s = await makeSupplier();
    const p = await makeProduct({ supplier: s._id });
    await PurchaseOrder.create({ supplier: s._id, product: p._id, quantity: 5, orderedAt: at('2026-11-01'), expectedAt: at('2026-11-05'), receivedAt: at('2026-11-04'), status: 'received' });
    await PurchaseOrder.create({ supplier: s._id, product: p._id, quantity: 5, orderedAt: at('2026-11-10'), expectedAt: at('2026-11-14'), receivedAt: at('2026-11-17'), status: 'received' });
    const k = await operationalKPIs(now);
    expect(k.avgLeadTime).toBe(5);
    expect(k.orderFulfillment).toBe(50);
  });

  it('demand forecast has actual for past months and null for future', async () => {
    const p = await makeProduct();
    await StockMovement.create({ product: p._id, type: 'out', quantity: 40, unfulfilled: 2, date: at('2026-11-15') });
    const horizon = Array.from({ length: 200 }, (_, i) => ({ date: new Date(Date.UTC(2026, 11, 11 + i)), predicted: 1 }));
    await Forecast.create({ product: p._id, model: 'test', horizon, backtest: [{ date: at('2026-11-15'), actual: 42, predicted: 40 }] });

    const f = await demandForecast(now);
    expect(f.labels).toHaveLength(12);
    expect(f.labels[5]).toBe('Nov');
    expect(f.labels[6]).toBe('Dec');
    expect(f.actual[5]).toBe(42);
    expect(f.actual.slice(6).every((v) => v === null)).toBe(true);
    expect(f.predicted[7]).toBe(31); // January: 31 days × 1/day
    expect(f.predicted[6]).toBe(21); // December: 0 actual so far + 21 forecast days (11th–31st)
  });

  it('top moving products are ranked by last-30-day outbound', async () => {
    const a = await makeProduct({ name: 'Fast' });
    const b = await makeProduct({ name: 'Slow' });
    await StockMovement.insertMany([
      { product: a._id, type: 'out', quantity: 100, date: at('2026-12-01') },
      { product: b._id, type: 'out', quantity: 25, date: at('2026-12-01') },
    ]);
    const top = await topMovingProducts(now);
    expect(top[0]).toMatchObject({ name: 'Fast', velocity: 100 });
    expect(top[1]).toMatchObject({ name: 'Slow', velocity: 25 });
  });
});

describe('dashboard and analytics routes', () => {
  it('return the shapes the frontend renders', async () => {
    const token = await loginAs('viewer');
    await makeProduct({ quantity: 0 });
    const dash = await request(app).get('/api/dashboard').set({ Authorization: `Bearer ${token}` });
    expect(dash.status).toBe(200);
    expect(dash.body).toMatchObject({ totalProducts: 1, outOfStock: 1, lowStock: 0, overstock: 0 });
    for (const key of ['totalValue', 'recentAlerts', 'topMoving', 'categoryBreakdown', 'monthlyTrends']) expect(dash.body).toHaveProperty(key);

    const an = await request(app).get('/api/analytics').set({ Authorization: `Bearer ${token}` });
    expect(an.status).toBe(200);
    for (const key of ['monthlyTrends', 'categoryBreakdown', 'demandForecast', 'topMovingProducts', 'turnoverByCategory', 'operationalKPIs']) {
      expect(an.body).toHaveProperty(key);
    }
    expect(an.body.turnoverByCategory.labels).toHaveLength(an.body.turnoverByCategory.rates.length);
  });
});

describe('review fixes: demand forecast', () => {
  it('does not double-count backtest days inside the current month', async () => {
    const p = await makeProduct();
    await StockMovement.create({ product: p._id, type: 'out', quantity: 10, date: at('2026-12-05') });
    const horizon = Array.from({ length: 200 }, (_, i) => ({ date: new Date(Date.UTC(2026, 11, 11 + i)), predicted: 1 }));
    const backtest = Array.from({ length: 10 }, (_, i) => ({ date: new Date(Date.UTC(2026, 11, 1 + i)), actual: i === 4 ? 10 : 0, predicted: 2 }));
    await Forecast.create({ product: p._id, model: 'test', horizon, backtest });
    const f = await demandForecast(now);
    expect(f.predicted[6]).toBe(31); // 10 actual (1st–10th) + 21 forecast days, backtest ignored
  });

  it('leaves past months unpredicted when a product with demand has no backtest', async () => {
    const a = await makeProduct();
    const b = await makeProduct();
    const nov = Array.from({ length: 30 }, (_, i) => ({ date: new Date(Date.UTC(2026, 10, 1 + i)), actual: 1, predicted: 1 }));
    await Forecast.create({ product: a._id, model: 'test', horizon: [], backtest: nov });
    await Forecast.create({ product: b._id, model: 'moving-average', horizon: [], backtest: [] });
    await StockMovement.create({ product: b._id, type: 'out', quantity: 50, date: at('2026-11-10') });
    const f = await demandForecast(now);
    expect(f.predicted[5]).toBeNull();
  });
});
