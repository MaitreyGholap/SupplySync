// Runs the forecaster for every product, then refreshes alerts. Usage: npm run forecast
import mongoose from 'mongoose';
import { connectDB } from '../config/db.js';
import { env } from '../config/env.js';
import { runForecasts } from '../services/forecastService.js';
import { runAlertEngine } from '../services/alertEngine.js';
import Forecast from '../models/Forecast.js';

try {
  await connectDB();
  console.log(`Forecasting with ${env.mlUrl || 'no ML_URL set (moving-average fallback)'} ...`);
  const result = await runForecasts({ log: console.log });
  const [summary] = await Forecast.aggregate([
    { $match: { 'metrics.mae': { $ne: null } } },
    { $group: { _id: null, mae: { $avg: '$metrics.mae' }, baseline: { $avg: '$metrics.baselineMae' }, mape: { $avg: '$metrics.mape' }, n: { $sum: 1 } } },
  ]);
  console.log(`Model: ${result.model}, products: ${result.products}`);
  if (summary) {
    const gain = (1 - summary.mae / summary.baseline) * 100;
    console.log(`Backtest (${summary.n} products, last 180 days): MAE ${summary.mae.toFixed(2)} vs seasonal-naive ${summary.baseline.toFixed(2)} (${gain.toFixed(1)}% better), MAPE ${summary.mape.toFixed(1)}%`);
  }
  const alerts = await runAlertEngine();
  console.log(`Alerts: ${alerts.active} active, ${alerts.created} new, ${alerts.resolved} resolved`);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
