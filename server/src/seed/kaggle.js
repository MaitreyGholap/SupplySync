// Optional real demand: Kaggle "Store Item Demand Forecasting Challenge" train.csv
// (columns date,store,item,sales; 50 items × 10 stores, 2013–2017). Item i+1 drives product i.
// Sales are summed across stores, the last `days` days are kept, and each series is scaled so
// its mean equals the product's base demand. Seasonality and weekly patterns stay real.
import { readFileSync, existsSync } from 'node:fs';
import { baseDemand } from './generate.js';

export function parseKaggleCsv(text) {
  const byItem = new Map(); // item -> Map(date -> sales)
  const lines = text.split(/\r?\n/);
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const [date, , item, sales] = line.split(',');
    const id = Number(item);
    if (!byItem.has(id)) byItem.set(id, new Map());
    const days = byItem.get(id);
    days.set(date, (days.get(date) ?? 0) + Number(sales));
  }
  const series = new Map();
  for (const [id, days] of byItem) {
    series.set(id, [...days.keys()].sort().map((d) => days.get(d)));
  }
  return series;
}

export function kaggleDemand(series, products, days) {
  const scaled = products.map((product, i) => {
    const raw = series.get(i + 1);
    if (!raw || raw.length < days) return null;
    const window = raw.slice(-days);
    const mean = window.reduce((s, v) => s + v, 0) / window.length;
    const scale = mean > 0 ? baseDemand(product) / mean : 0;
    return window.map((v) => v * scale);
  });
  if (scaled.some((s) => s === null)) throw new Error(`Kaggle data needs ${products.length} items with ${days} days each`);
  return (productIndex, dayIndex) => scaled[productIndex][dayIndex];
}

export function loadKaggleDemand(csvPath, products, days) {
  if (!existsSync(csvPath)) return null;
  return kaggleDemand(parseKaggleCsv(readFileSync(csvPath, 'utf8')), products, days);
}
