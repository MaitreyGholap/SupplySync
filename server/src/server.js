import { createApp } from './app.js';
import { connectDB } from './config/db.js';
import { env } from './config/env.js';

const conn = await connectDB();
console.log(`MongoDB connected: ${conn.host}/${conn.name}`);

createApp().listen(env.port, () => {
  console.log(`SupplySync API listening on http://localhost:${env.port}`);
});
