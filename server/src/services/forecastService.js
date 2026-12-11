import Product from '../models/Product.js';
import StockMovement from '../models/StockMovement.js';
import Forecast from '../models/Forecast.js';
import { env } from '../config/env.js';

const DAY_MS = 86_400_000;
const HISTORY_DAYS = 730;
const FALLBACK_MODEL = 'moving-average';

const utcDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const iso = (d) => d.toISOString().slice(0, 10);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

// Daily demand (shipped + lost to stockouts) per product, up to and including yesterday.
// Days without an outbound movement count as zero demand.
export async function loadDemandHistory(now = new Date()) {
  const end = new Date(utcDay(now).getTime() - DAY_MS);
  const start = new Date(end.getTime() - (HISTORY_DAYS - 1) * DAY_MS);
  const rows = await StockMovement.aggregate([
    { $match: { type: 'out', date: { $gte: start, $lt: new Date(end.getTime() + DAY_MS) } } },
    {
      $group: {
        _id: { product: '$product', day: { $dateToString: { format: '%Y-%m-%d', date: '$date' } } },
        units: { $sum: { $add: ['$quantity', '$unfulfilled'] } },
      },
    },
  ]);

  const byProduct = new Map();
  for (const r of rows) {
    const key = String(r._id.product);
    if (!byProduct.has(key)) byProduct.set(key, new Map());
    byProduct.get(key).set(r._id.day, r.units);
  }

  const history = new Map();
  for (const [pid, days] of byProduct) {
    const first = [...days.keys()].sort()[0];
    const points = [];
    for (let t = new Date(`${first}T00:00:00Z`).getTime(); t <= end.getTime(); t += DAY_MS) {
      const day = iso(new Date(t));
      points.push({ date: day, units: days.get(day) ?? 0 });
    }
    history.set(pid, points);
  }
  return { history, end };
}

function movingAverage(points, end, horizonDays) {
  const level = mean(points.slice(-28).map((p) => p.units));
  return {
    model: FALLBACK_MODEL,
    horizon: Array.from({ length: horizonDays }, (_, i) => ({ date: iso(new Date(end.getTime() + (i + 1) * DAY_MS)), predicted: level })),
    backtest: [],
    metrics: { mae: null, baseline_mae: null, mape: null },
  };
}

async function callMlService({ mlUrl, fetchImpl, series, horizonDays, backtestDays }) {
  const res = await fetchImpl(`${mlUrl.replace(/\/$/, '')}/forecast`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ horizon_days: horizonDays, backtest_days: backtestDays, series }),
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok) throw new Error(`ML service responded ${res.status}`);
  const body = await res.json();
  return new Map(body.results.map((r) => [r.product_id, r]));
}

/**
 * Forecasts every product and stores one Forecast document per product.
 * Uses the Python service when reachable, otherwise a 28-day moving average.
 */
export async function runForecasts({ mlUrl = env.mlUrl, fetchImpl = fetch, now = new Date(), horizonDays = 180, backtestDays = 180, log = () => {} } = {}) {
  const products = await Product.find({}, { _id: 1 }).lean();
  const { history, end } = await loadDemandHistory(now);
  const series = products.map((p) => ({ product_id: String(p._id), history: history.get(String(p._id)) ?? [] }));

  let mlResults = null;
  const withHistory = series.filter((s) => s.history.length);
  if (mlUrl && withHistory.length) {
    try {
      mlResults = await callMlService({ mlUrl, fetchImpl, series: withHistory, horizonDays, backtestDays });
    } catch (err) {
      log(`ML service unavailable (${err.message}); using ${FALLBACK_MODEL}`);
    }
  }

  const generatedAt = new Date();
  await Promise.all(
    series.map((s) => {
      const r = mlResults?.get(s.product_id) ?? movingAverage(s.history, end, horizonDays);
      const toPoint = (p) => ({ date: new Date(`${p.date}T00:00:00Z`), predicted: p.predicted, actual: p.actual ?? null });
      return Forecast.findOneAndUpdate(
        { product: s.product_id },
        {
          model: r.model,
          generatedAt,
          horizon: r.horizon.map(toPoint),
          backtest: r.backtest.map(toPoint),
          metrics: { mae: r.metrics.mae, baselineMae: r.metrics.baseline_mae, mape: r.metrics.mape },
          avgDailyDemand: mean(r.horizon.slice(0, 30).map((p) => p.predicted)),
          recentDailyDemand: mean(s.history.slice(-30).map((p) => p.units)),
        },
        { upsert: true },
      );
    }),
  );

  return { model: mlResults ? 'hist-gradient-boosting' : FALLBACK_MODEL, products: series.length };
}
