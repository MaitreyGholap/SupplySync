import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { app, loginAs, makeSupplier, makeProduct } from './helpers.js';
import StockMovement from '../src/models/StockMovement.js';
import Product from '../src/models/Product.js';
import Forecast from '../src/models/Forecast.js';
import Alert from '../src/models/Alert.js';
import PurchaseOrder from '../src/models/PurchaseOrder.js';

let token;
const auth = () => ({ Authorization: `Bearer ${token}` });

beforeEach(async () => {
  token = await loginAs('manager');
});

describe('products API', () => {
  it('lists products with id, supplierId and a derived status', async () => {
    const supplier = await makeSupplier();
    await makeProduct({ name: 'Empty', quantity: 0, supplier: supplier._id });
    await makeProduct({ name: 'Low', quantity: 20 });
    await makeProduct({ name: 'Full', quantity: 190 });
    await makeProduct({ name: 'Fine', quantity: 100 });

    const res = await request(app).get('/api/products').set(auth());
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.map((p) => [p.name, p]));
    expect(byName.Empty.status).toBe('out');
    expect(byName.Low.status).toBe('low');
    expect(byName.Full.status).toBe('overstock');
    expect(byName.Fine.status).toBe('in-stock');
    expect(byName.Empty.supplierId).toBe(supplier.id);
    expect(byName.Empty.id).toEqual(expect.any(String));
    expect(byName.Empty._id).toBeUndefined();
  });

  it('creates, updates and deletes a product', async () => {
    const created = await request(app).post('/api/products').set(auth()).send({
      name: 'Relay', sku: 'ELEC-100', category: 'Electronics', quantity: 10, minStock: 5, maxStock: 100, price: 450,
    });
    expect(created.status).toBe(201);
    expect(created.body.warehouse).toBe('Warehouse A - Mumbai');

    const updated = await request(app).put(`/api/products/${created.body.id}`).set(auth()).send({ price: 500 });
    expect(updated.status).toBe(200);
    expect(updated.body.price).toBe(500);

    const del = await request(app).delete(`/api/products/${created.body.id}`).set(auth());
    expect(del.status).toBe(200);
    expect(await Product.countDocuments()).toBe(0);
  });

  it('rejects a duplicate SKU with 409', async () => {
    await makeProduct({ sku: 'DUP-1' });
    const res = await request(app).post('/api/products').set(auth()).send({
      name: 'Dup', sku: 'DUP-1', category: 'Electronics', quantity: 1, minStock: 1, maxStock: 10, price: 1,
    });
    expect(res.status).toBe(409);
  });

  it('rejects minStock above maxStock with 400', async () => {
    const res = await request(app).post('/api/products').set(auth()).send({
      name: 'Bad', sku: 'BAD-1', category: 'Electronics', quantity: 1, minStock: 50, maxStock: 10, price: 1,
    });
    expect(res.status).toBe(400);
  });

  it('records an outbound movement and lowers stock', async () => {
    const product = await makeProduct({ quantity: 30 });
    const res = await request(app)
      .post(`/api/products/${product.id}/movements`)
      .set(auth())
      .send({ type: 'out', quantity: 12 });
    expect(res.status).toBe(201);
    expect(res.body.product.quantity).toBe(18);
    expect(await StockMovement.countDocuments({ product: product._id, type: 'out' })).toBe(1);
  });

  it('refuses an outbound movement larger than stock', async () => {
    const product = await makeProduct({ quantity: 5 });
    const res = await request(app)
      .post(`/api/products/${product.id}/movements`)
      .set(auth())
      .send({ type: 'out', quantity: 6 });
    expect(res.status).toBe(400);
  });

  it('deleting a product removes its dependent records', async () => {
    const supplier = await makeSupplier();
    const product = await makeProduct({ supplier: supplier._id });
    await StockMovement.create({ product: product._id, type: 'out', quantity: 3, date: new Date() });
    await Forecast.create({ product: product._id, model: 'test', horizon: [], backtest: [] });
    await Alert.create({ key: `stockout:${product.id}`, type: 'stockout', severity: 'critical', title: 'x', product: product._id });
    await PurchaseOrder.create({ supplier: supplier._id, product: product._id, quantity: 5, expectedAt: new Date() });

    const res = await request(app).delete(`/api/products/${product.id}`).set(auth());
    expect(res.status).toBe(200);
    expect(await StockMovement.countDocuments()).toBe(0);
    expect(await Forecast.countDocuments()).toBe(0);
    expect(await Alert.countDocuments()).toBe(0);
    expect(await PurchaseOrder.countDocuments({ status: 'open' })).toBe(0);
  });

  it('returns 404 for an unknown product id', async () => {
    const res = await request(app).put('/api/products/507f1f77bcf86cd799439011').set(auth()).send({ price: 1 });
    expect(res.status).toBe(404);
  });
});

describe('review fixes: stock changes go through the ledger', () => {
  it('editing quantity records an adjust movement', async () => {
    const product = await makeProduct({ quantity: 30 });
    const res = await request(app).put(`/api/products/${product.id}`).set(auth()).send({ quantity: 25, expectedQuantity: 30 });
    expect(res.status).toBe(200);
    expect(res.body.quantity).toBe(25);
    const m = await StockMovement.findOne({ product: product._id });
    expect(m).toMatchObject({ type: 'adjust', quantity: -5 });
  });

  it('rejects a quantity edit based on stale stock with 409', async () => {
    const product = await makeProduct({ quantity: 30 });
    await Product.updateOne({ _id: product._id }, { quantity: 20 }); // someone shipped 10 meanwhile
    const res = await request(app).put(`/api/products/${product.id}`).set(auth()).send({ quantity: 25, expectedQuantity: 30 });
    expect(res.status).toBe(409);
    expect((await Product.findById(product._id)).quantity).toBe(20);
  });

  it('creating a product with stock records an opening in movement', async () => {
    const res = await request(app).post('/api/products').set(auth()).send({
      name: 'Gear', sku: 'GEAR-1', category: 'Electronics', quantity: 12, minStock: 1, maxStock: 50, price: 10,
    });
    const m = await StockMovement.findOne({ product: res.body.id });
    expect(m).toMatchObject({ type: 'in', quantity: 12 });
  });
});
