import { describe, it, expect } from 'vitest';
import catalog from '../src/seed/catalog.json' with { type: 'json' };
import { generateHistory } from '../src/seed/generate.js';
import { parseKaggleCsv, kaggleDemand } from '../src/seed/kaggle.js';

const endDate = new Date('2026-12-11T00:00:00Z');
const run = (opts = {}) => generateHistory({ products: catalog.products, suppliers: catalog.suppliers, endDate, ...opts });

const full = run();

describe('generateHistory', () => {
  it('is deterministic for a seed', () => {
    const again = run();
    expect(again.finalQuantities).toEqual(full.finalQuantities);
    expect(again.movements.length).toBe(full.movements.length);
    expect(again.movements.slice(0, 50)).toEqual(full.movements.slice(0, 50));
    expect(run({ seed: 7 }).finalQuantities).not.toEqual(full.finalQuantities);
  });

  it('covers the requested number of days ending on endDate', () => {
    const dates = full.movements.map((m) => m.date.getTime());
    expect(Math.max(...dates)).toBeLessThanOrEqual(endDate.getTime());
    expect((Math.max(...dates) - Math.min(...dates)) / 86_400_000).toBeGreaterThanOrEqual(728);
  });

  it('never ships more than stock on hand', () => {
    const balance = [...full.initialQuantities];
    const sorted = [...full.movements].sort((a, b) => a.date - b.date || order(a) - order(b));
    for (const m of sorted) {
      balance[m.productIndex] += m.type === 'out' ? -m.quantity : m.quantity;
      expect(balance[m.productIndex]).toBeGreaterThanOrEqual(0);
    }
    expect(balance).toEqual(full.finalQuantities);
  });

  it('records unfulfilled demand during stockouts', () => {
    const outIdx = catalog.products.findIndex((p) => p.scenario === 'out');
    const lost = full.movements.filter((m) => m.productIndex === outIdx && m.unfulfilled > 0);
    expect(lost.length).toBeGreaterThan(0);
    expect(full.finalQuantities[outIdx]).toBe(0);
  });

  it('late-supplier orders arrive after expectedAt more often', () => {
    const lateShare = (name) => {
      const ref = catalog.suppliers.find((s) => s.name === name).ref;
      const pos = full.purchaseOrders.filter((po) => po.supplierRef === ref && po.receivedAt);
      return pos.filter((po) => po.receivedAt > po.expectedAt).length / pos.length;
    };
    expect(lateShare('TexFab India')).toBeGreaterThan(lateShare('TechCore Components'));
  });

  it('shows weekly seasonality', () => {
    const outs = full.movements.filter((m) => m.type === 'out');
    const mean = (xs) => xs.reduce((s, m) => s + m.quantity + m.unfulfilled, 0) / xs.length;
    const sunday = outs.filter((m) => m.date.getUTCDay() === 0);
    const weekday = outs.filter((m) => m.date.getUTCDay() >= 1 && m.date.getUTCDay() <= 5);
    expect(mean(sunday)).toBeLessThan(mean(weekday) * 0.7);
  });

  it('ends each scenario in the matching stock state', () => {
    const states = catalog.products.map((p, i) => {
      const q = full.finalQuantities[i];
      if (q === 0) return 'out';
      if (q <= p.minStock) return 'low';
      if (q >= p.maxStock * 0.9) return 'overstock';
      return 'in-stock';
    });
    const match = catalog.products.filter((p, i) => states[i] === p.scenario).length;
    expect(match / catalog.products.length).toBeGreaterThan(0.7);
  });
});

describe('kaggle importer', () => {
  const csv = 'date,store,item,sales\n2017-01-01,1,1,10\n2017-01-01,2,1,30\n2017-01-02,1,1,20\n2017-01-02,2,1,20\n2017-01-01,1,2,5\n2017-01-02,1,2,7\n';

  it('sums sales across stores per item and day', () => {
    const series = parseKaggleCsv(csv);
    expect(series.get(1)).toEqual([40, 40]);
    expect(series.get(2)).toEqual([5, 7]);
  });

  it('scales an item series to the product base demand', () => {
    const demand = kaggleDemand(parseKaggleCsv(csv), [{ maxStock: 90 }], 2);
    // base = 90 / 45 = 2, item 1 mean = 40 → scale 0.05
    expect(demand(0, 0)).toBeCloseTo(2);
    expect(demand(0, 1)).toBeCloseTo(2);
  });
});

function order(m) {
  return m.type === 'in' ? 0 : m.type === 'out' ? 1 : 2;
}

describe('seedDatabase', () => {
  it('loads catalogue and history into MongoDB with supplier metrics', async () => {
    const { seedDatabase } = await import('../src/seed/seed.js');
    const { default: Product } = await import('../src/models/Product.js');
    const { default: Supplier } = await import('../src/models/Supplier.js');
    const { default: User } = await import('../src/models/User.js');
    await seedDatabase({ endDate, csvPath: 'does-not-exist.csv', log: () => {} });
    expect(await Product.countDocuments()).toBe(48);
    const texfab = await Supplier.findOne({ name: 'TexFab India' });
    expect(texfab.metrics.totalOrders).toBeGreaterThan(10);
    const admin = await User.findOne({ email: 'admin@supplysync.com' });
    expect(admin.passwordHash).not.toBe('admin123');
  }, 120000);
});
