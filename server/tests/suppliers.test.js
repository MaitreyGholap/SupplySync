import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app, loginAs, makeSupplier, makeProduct, day } from './helpers.js';
import PurchaseOrder from '../src/models/PurchaseOrder.js';
import Product from '../src/models/Product.js';
import { computeSupplierMetrics, refreshSupplierMetrics } from '../src/services/supplierMetrics.js';

let token;
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeEach(async () => {
  token = await loginAs('manager');
});

async function receivedOrder(supplier, product, { ordered, expected, received }) {
  return PurchaseOrder.create({
    supplier: supplier._id,
    product: product._id,
    quantity: 10,
    orderedAt: day(ordered),
    expectedAt: day(expected),
    receivedAt: day(received),
    status: 'received',
  });
}

describe('supplier metrics', () => {
  it('computes reliability and lead time from received orders', async () => {
    const supplier = await makeSupplier();
    const product = await makeProduct({ supplier: supplier._id });
    await receivedOrder(supplier, product, { ordered: '2026-01-01', expected: '2026-01-05', received: '2026-01-03' }); // 2d, on time
    await receivedOrder(supplier, product, { ordered: '2026-02-01', expected: '2026-02-05', received: '2026-02-05' }); // 4d, on time
    await receivedOrder(supplier, product, { ordered: '2026-03-01', expected: '2026-03-05', received: '2026-03-07' }); // 6d, late
    await PurchaseOrder.create({ supplier: supplier._id, product: product._id, quantity: 5, expectedAt: day('2026-04-05') }); // open, ignored

    const m = await computeSupplierMetrics(supplier._id);
    expect(m).toEqual({
      deliveryReliability: 67,
      avgLeadDays: 4,
      totalOrders: 3,
      onTimeDelivery: 2,
      productsSupplied: 1,
    });
  });

  it('flags a supplier as warning below 85% on-time', async () => {
    const supplier = await makeSupplier();
    const product = await makeProduct({ supplier: supplier._id });
    await receivedOrder(supplier, product, { ordered: '2026-01-01', expected: '2026-01-05', received: '2026-01-09' });
    await refreshSupplierMetrics(supplier._id);

    const res = await request(app).get('/api/suppliers').set(auth());
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ status: 'warning', deliveryReliability: 0, totalOrders: 1, avgLeadDays: 8 });
    expect(res.body[0].metrics).toBeUndefined();
  });
});

describe('purchase orders', () => {
  it('receiving a PO adds stock and records lastRestocked', async () => {
    const supplier = await makeSupplier();
    const product = await makeProduct({ supplier: supplier._id, quantity: 4 });
    const created = await request(app)
      .post('/api/purchase-orders')
      .set(auth())
      .send({ productId: product.id, quantity: 20 });
    expect(created.status).toBe(201);
    expect(created.body.supplierId).toBe(supplier.id);
    expect(created.body.status).toBe('open');

    const received = await request(app).patch(`/api/purchase-orders/${created.body.id}/receive`).set(auth());
    expect(received.status).toBe(200);
    expect(received.body.status).toBe('received');

    const after = await Product.findById(product._id);
    expect(after.quantity).toBe(24);
    expect(after.lastRestocked).toBeInstanceOf(Date);
  });

  it('receiving twice is a 409', async () => {
    const supplier = await makeSupplier();
    const product = await makeProduct({ supplier: supplier._id });
    const po = await PurchaseOrder.create({ supplier: supplier._id, product: product._id, quantity: 5, expectedAt: new Date() });
    await request(app).patch(`/api/purchase-orders/${po.id}/receive`).set(auth());
    const again = await request(app).patch(`/api/purchase-orders/${po.id}/receive`).set(auth());
    expect(again.status).toBe(409);
  });

  it('refuses a PO for a product with no supplier unless one is given', async () => {
    const product = await makeProduct();
    const res = await request(app).post('/api/purchase-orders').set(auth()).send({ productId: product.id, quantity: 5 });
    expect(res.status).toBe(400);
  });
});
