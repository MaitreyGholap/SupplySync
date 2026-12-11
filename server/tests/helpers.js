import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createApp } from '../src/app.js';
import User from '../src/models/User.js';
import Supplier from '../src/models/Supplier.js';
import Product from '../src/models/Product.js';

export const app = createApp();

export async function createUser({ role = 'admin', email = `${role}@test.com`, password = 'secret123' } = {}) {
  const user = await User.create({
    name: `${role} user`,
    email,
    passwordHash: await bcrypt.hash(password, 4),
    role,
  });
  return { user, email, password };
}

export async function loginAs(role = 'admin') {
  const { email, password } = await createUser({ role });
  const res = await request(app).post('/api/auth/login').send({ email, password });
  return res.body.token;
}

export function makeSupplier(overrides = {}) {
  return Supplier.create({
    name: 'TechCore Components',
    contact: 'Rajesh Kumar',
    email: 'rajesh@techcore.in',
    location: 'Pune',
    rating: 4.5,
    ...overrides,
  });
}

export function makeProduct(overrides = {}) {
  return Product.create({
    name: 'Servo Motor',
    sku: `SKU-${Math.random().toString(36).slice(2, 8)}`,
    category: 'Electronics',
    quantity: 50,
    minStock: 20,
    maxStock: 200,
    price: 100,
    warehouse: 'Warehouse A - Mumbai',
    ...overrides,
  });
}

export const day = (iso) => new Date(`${iso}T00:00:00.000Z`);
