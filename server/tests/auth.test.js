import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { app, createUser, loginAs } from './helpers.js';

describe('POST /api/auth/login', () => {
  it('returns a token and the user without the password hash', async () => {
    const { email, password } = await createUser({ role: 'manager' });
    const res = await request(app).post('/api/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toMatchObject({ email, role: 'manager' });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.id).toEqual(expect.any(String));
  });

  it('rejects a wrong password with 401', async () => {
    const { email } = await createUser();
    const res = await request(app).post('/api/auth/login').send({ email, password: 'nope-nope' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid email or password');
  });

  it('rejects a malformed body with 400', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'not-an-email' });
    expect(res.status).toBe(400);
  });
});

describe('protected routes', () => {
  it('reject requests without a token', async () => {
    const res = await request(app).get('/api/products');
    expect(res.status).toBe(401);
  });

  it('GET /api/auth/me returns the logged-in user', async () => {
    const token = await loginAs('admin');
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.role).toBe('admin');
  });

  it('viewers cannot create products', async () => {
    const token = await loginAs('viewer');
    const res = await request(app)
      .post('/api/products')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'X', sku: 'X-1', category: 'Electronics', quantity: 1, minStock: 1, maxStock: 10, price: 1 });
    expect(res.status).toBe(403);
  });
});
