// Wipes the database and loads the catalogue plus two years of history.
// Usage: npm run seed            (generated demand)
//        KAGGLE_TRAIN_CSV=path npm run seed   (real Kaggle demand, if the file exists)
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import catalog from './catalog.json' with { type: 'json' };
import { generateHistory } from './generate.js';
import { loadKaggleDemand } from './kaggle.js';
import { connectDB } from '../config/db.js';
import User from '../models/User.js';
import Supplier from '../models/Supplier.js';
import Product from '../models/Product.js';
import StockMovement from '../models/StockMovement.js';
import PurchaseOrder from '../models/PurchaseOrder.js';
import Forecast from '../models/Forecast.js';
import Alert from '../models/Alert.js';
import { refreshSupplierMetrics } from '../services/supplierMetrics.js';

const DAYS = 730;
const defaultCsv = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/kaggle/train.csv');

export async function seedDatabase({ endDate = new Date(), csvPath = process.env.KAGGLE_TRAIN_CSV || defaultCsv, log = console.log } = {}) {
  const demand = loadKaggleDemand(csvPath, catalog.products, DAYS);
  log(`Demand source: ${demand ? `Kaggle (${csvPath})` : 'generated'}`);
  const history = generateHistory({ products: catalog.products, suppliers: catalog.suppliers, endDate, days: DAYS, demand });

  await Promise.all([User, Supplier, Product, StockMovement, PurchaseOrder, Forecast, Alert].map((m) => m.deleteMany({})));

  await User.insertMany(
    await Promise.all(catalog.users.map(async ({ password, ...u }) => ({ ...u, passwordHash: await bcrypt.hash(password, 10) }))),
  );

  const suppliers = await Supplier.insertMany(
    catalog.suppliers.map(({ ref, simReliability, ...s }) => s), // eslint-disable-line no-unused-vars
  );
  const supplierIdByRef = new Map(catalog.suppliers.map((s, i) => [s.ref, suppliers[i]._id]));

  const products = await Product.insertMany(
    catalog.products.map(({ supplierRef, scenario, ...p }, i) => ({ // eslint-disable-line no-unused-vars
      ...p,
      supplier: supplierIdByRef.get(supplierRef) ?? null,
      quantity: history.finalQuantities[i],
      lastRestocked: history.lastRestocked[i],
    })),
  );
  const productId = (i) => products[i]._id;

  const movements = history.movements.map(({ productIndex, ...m }) => ({ ...m, product: productId(productIndex) }));
  for (let i = 0; i < movements.length; i += 5000) {
    await StockMovement.insertMany(movements.slice(i, i + 5000), { ordered: false });
  }

  await PurchaseOrder.insertMany(
    history.purchaseOrders.map(({ productIndex, supplierRef, ...po }) => ({
      ...po,
      product: productId(productIndex),
      supplier: supplierIdByRef.get(supplierRef),
    })),
  );

  await refreshSupplierMetrics();
  log(`Seeded ${products.length} products, ${suppliers.length} suppliers, ${movements.length} movements, ${history.purchaseOrders.length} purchase orders`);
  return { products: products.length, movements: movements.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    await connectDB();
    await seedDatabase();
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}
