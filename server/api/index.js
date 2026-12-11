// Vercel serverless entry: one function serves the whole Express app.
// The MongoDB connection is opened once per warm instance and reused across requests.
import { createApp } from '../src/app.js';
import { connectDB } from '../src/config/db.js';

const app = createApp();
let ready;

export default async function handler(req, res) {
  try {
    ready ??= connectDB();
    await ready;
  } catch (err) {
    ready = undefined; // retry on the next request
    console.error('Database connection failed:', err.message);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Database unavailable, try again shortly' }));
    return;
  }
  return app(req, res);
}
