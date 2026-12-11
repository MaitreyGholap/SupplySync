import mongoose from 'mongoose';
import { toClient } from './plugins.js';

const pointSchema = new mongoose.Schema(
  { date: Date, predicted: Number, actual: { type: Number, default: null } },
  { _id: false },
);

// Latest forecast per product, written by services/forecastService.js
const forecastSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, unique: true },
    model: { type: String, required: true },
    generatedAt: { type: Date, default: Date.now },
    horizon: [pointSchema], // future days
    backtest: [pointSchema], // held-out past days, predicted vs actual
    metrics: {
      mae: Number,
      baselineMae: Number,
      mape: Number,
    },
    avgDailyDemand: Number, // mean predicted demand over the next 30 days
    recentDailyDemand: Number, // mean actual demand over the last 30 days
  },
  { timestamps: true },
);

toClient(forecastSchema, (ret) => {
  ret.productId = String(ret.product);
  delete ret.product;
});

export default mongoose.model('Forecast', forecastSchema);
