import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app, loginAs, makeSupplier, makeProduct } from './helpers.js';
import Forecast from '../src/models/Forecast.js';
import Alert from '../src/models/Alert.js';
import Product from '../src/models/Product.js';
import { runAlertEngine } from '../src/services/alertEngine.js';

const forecastFor = (product, avgDailyDemand, recentDailyDemand = avgDailyDemand) =>
  Forecast.create({ product: product._id, model: 'test', horizon: [], backtest: [], avgDailyDemand, recentDailyDemand });

let supplier;
beforeEach(async () => {
  supplier = await makeSupplier({ name: 'TechCore Components', quotedLeadDays: 5 });
});

describe('alert engine', () => {
  it('creates a critical stockout alert for zero stock', async () => {
    const product = await makeProduct({ name: 'Thermal Sensor', quantity: 0, supplier: supplier._id });
    await forecastFor(product, 3);
    await runAlertEngine();
    const alert = await Alert.findOne({ type: 'stockout' });
    expect(alert).toMatchObject({ severity: 'critical', isRead: false });
    expect(String(alert.product)).toBe(product.id);
    expect(alert.title).toContain('Thermal Sensor');
  });

  it('creates a restock alert when days of cover < supplier lead time', async () => {
    const product = await makeProduct({ name: 'Servo Motor', quantity: 10, minStock: 5, maxStock: 200, supplier: supplier._id });
    await forecastFor(product, 5); // 2 days of cover, 5-day lead time
    await runAlertEngine();
    const alert = await Alert.findOne({ type: 'restock' });
    expect(alert.severity).toBe('critical');
    expect(alert.recommendation).toContain('TechCore Components');
    expect(alert.recommendation).toContain('165 units'); // 5/day × (5 + 30) days − 10 on hand
  });

  it('creates an overstock alert', async () => {
    const product = await makeProduct({ quantity: 190, maxStock: 200, supplier: supplier._id });
    await forecastFor(product, 1);
    await runAlertEngine();
    expect(await Alert.countDocuments({ type: 'overstock', severity: 'info' })).toBe(1);
  });

  it('creates a demand alert when the forecast rises 25% above recent demand', async () => {
    const product = await makeProduct({ quantity: 100, supplier: supplier._id });
    await forecastFor(product, 2, 1.5);
    await runAlertEngine();
    expect(await Alert.countDocuments({ type: 'demand' })).toBe(1);
  });

  it('creates a supplier alert below 85% on-time delivery', async () => {
    await supplier.updateOne({ metrics: { deliveryReliability: 72, totalOrders: 20, onTimeDelivery: 14, avgLeadDays: 6, productsSupplied: 2 } });
    await runAlertEngine();
    const alert = await Alert.findOne({ type: 'supplier' });
    expect(alert.severity).toBe('warning');
    expect(alert.title).toContain('TechCore Components');
  });

  it('re-running does not duplicate alerts', async () => {
    const product = await makeProduct({ quantity: 0, supplier: supplier._id });
    await forecastFor(product, 3);
    await runAlertEngine();
    await runAlertEngine();
    expect(await Alert.countDocuments({ type: 'stockout' })).toBe(1);
  });

  it('resolves an alert when the condition clears', async () => {
    const product = await makeProduct({ quantity: 0, supplier: supplier._id });
    await forecastFor(product, 3);
    await runAlertEngine();
    await Product.updateOne({ _id: product._id }, { quantity: 120 });
    const { resolved } = await runAlertEngine();
    expect(resolved).toBe(1);
    const alert = await Alert.findOne({ type: 'stockout' });
    expect(alert.resolvedAt).toBeInstanceOf(Date);
  });

  it('keeps isRead when re-run', async () => {
    const product = await makeProduct({ quantity: 0, supplier: supplier._id });
    await forecastFor(product, 3);
    await runAlertEngine();
    await Alert.updateMany({}, { isRead: true });
    await runAlertEngine();
    expect((await Alert.findOne({ type: 'stockout' })).isRead).toBe(true);
  });
});

describe('alerts stay current', () => {
  it('an outbound movement that empties stock raises a stockout alert immediately', async () => {
    const token = await loginAs('manager');
    const product = await makeProduct({ quantity: 4, supplier: supplier._id });
    await request(app).post(`/api/products/${product.id}/movements`).set({ Authorization: `Bearer ${token}` }).send({ type: 'out', quantity: 4 });
    expect(await Alert.countDocuments({ type: 'stockout', resolvedAt: null })).toBe(1);
  });
});

describe('alerts API', () => {
  it('lists unresolved alerts newest first and marks one read', async () => {
    const token = await loginAs('manager');
    const auth = { Authorization: `Bearer ${token}` };
    await Alert.create({ key: 'a', type: 'stockout', severity: 'critical', title: 'old', timestamp: new Date('2026-01-01') });
    await Alert.create({ key: 'b', type: 'restock', severity: 'warning', title: 'new', timestamp: new Date('2026-02-01') });
    await Alert.create({ key: 'c', type: 'restock', severity: 'warning', title: 'gone', resolvedAt: new Date() });

    const list = await request(app).get('/api/alerts').set(auth);
    expect(list.body.map((a) => a.title)).toEqual(['new', 'old']);

    const read = await request(app).patch(`/api/alerts/${list.body[0].id}/read`).set(auth);
    expect(read.status).toBe(200);
    expect((await Alert.findOne({ key: 'b' })).isRead).toBe(true);
  });
});

describe('review fixes: alert engine', () => {
  it('concurrent runs never fail and never duplicate', async () => {
    const product = await makeProduct({ quantity: 0, supplier: supplier._id });
    await forecastFor(product, 3);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => runAlertEngine()));
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(0);
    expect(await Alert.countDocuments({ type: 'stockout' })).toBe(1);
  });

  it('never recommends ordering past max capacity', async () => {
    const product = await makeProduct({ quantity: 150, minStock: 5, maxStock: 200, supplier: supplier._id });
    await forecastFor(product, 40); // 3.75 days cover < 5-day lead
    await runAlertEngine();
    const alert = await Alert.findOne({ type: 'restock' });
    expect(alert.recommendation).toContain('50 units');
  });
});
