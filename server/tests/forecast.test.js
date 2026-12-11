import { describe, it, expect } from 'vitest';
import { makeProduct } from './helpers.js';
import StockMovement from '../src/models/StockMovement.js';
import Forecast from '../src/models/Forecast.js';
import { runForecasts } from '../src/services/forecastService.js';

const now = new Date('2026-12-11T12:00:00Z');
const DAY = 86_400_000;

async function dailyOut(product, days, units, unfulfilled = 0) {
  const rows = [];
  for (let i = 1; i <= days; i += 1) {
    rows.push({ product: product._id, type: 'out', quantity: units, unfulfilled, date: new Date(now.getTime() - i * DAY) });
  }
  await StockMovement.insertMany(rows);
}

describe('runForecasts', () => {
  it('falls back when the ML service is unreachable', async () => {
    const product = await makeProduct();
    await dailyOut(product, 60, 10);
    const result = await runForecasts({ mlUrl: 'http://127.0.0.1:9', now });
    expect(result.model).toBe('moving-average');
    const f = await Forecast.findOne({ product: product._id });
    expect(f.model).toBe('moving-average');
    expect(f.avgDailyDemand).toBeCloseTo(10, 0);
    expect(f.horizon).toHaveLength(180);
  });

  it('forecasts a product with no history using fallback', async () => {
    const product = await makeProduct();
    await runForecasts({ mlUrl: '', now });
    const f = await Forecast.findOne({ product: product._id });
    expect(f.avgDailyDemand).toBe(0);
    expect(f.horizon).toHaveLength(180);
  });

  it('stores ML results when the service answers', async () => {
    const product = await makeProduct();
    await dailyOut(product, 3, 4, 2); // demand = shipped + lost = 6
    let sent;
    const fetchImpl = async (url, init) => {
      sent = JSON.parse(init.body);
      const horizon = Array.from({ length: 180 }, (_, i) => ({
        date: new Date(now.getTime() + (i + 1) * DAY).toISOString().slice(0, 10),
        predicted: 5,
      }));
      return new Response(JSON.stringify({
        model: 'hist-gradient-boosting',
        results: [{
          product_id: product.id,
          model: 'hist-gradient-boosting',
          horizon,
          backtest: [{ date: '2026-12-01', actual: 6, predicted: 5 }],
          metrics: { mae: 1, baseline_mae: 2, mape: 10 },
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const result = await runForecasts({ mlUrl: 'http://ml.test', fetchImpl, now });
    expect(result.model).toBe('hist-gradient-boosting');
    expect(sent.series[0].history.map((p) => p.units)).toEqual([6, 6, 6]);

    const f = await Forecast.findOne({ product: product._id });
    expect(f.model).toBe('hist-gradient-boosting');
    expect(f.metrics.baselineMae).toBe(2);
    expect(f.avgDailyDemand).toBe(5);
    expect(f.backtest[0].actual).toBe(6);
  });
});
