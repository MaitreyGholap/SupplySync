import mongoose from 'mongoose';
import { toClient } from './plugins.js';

// One row per stock change. `out` rows are the demand history the forecaster learns from:
// `quantity` is what shipped, `unfulfilled` is demand lost because stock ran out.
const movementSchema = new mongoose.Schema({
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  type: { type: String, enum: ['in', 'out', 'adjust'], required: true },
  quantity: { type: Number, required: true },
  unfulfilled: { type: Number, default: 0, min: 0 },
  date: { type: Date, required: true, default: Date.now },
  reference: { type: String, default: null },
});

movementSchema.index({ product: 1, date: 1 });
movementSchema.index({ type: 1, date: 1 });

toClient(movementSchema, (ret) => {
  ret.productId = String(ret.product);
  delete ret.product;
});

export default mongoose.model('StockMovement', movementSchema);
