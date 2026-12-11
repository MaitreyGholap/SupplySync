import mongoose from 'mongoose';
import { toClient } from './plugins.js';

export const ALERT_TYPES = ['restock', 'stockout', 'overstock', 'supplier', 'demand', 'efficiency'];

const alertSchema = new mongoose.Schema(
  {
    // Stable identity of the condition, e.g. "stockout:<productId>". The alert engine
    // upserts on this key so re-running it does not duplicate alerts.
    key: { type: String, required: true, unique: true },
    type: { type: String, enum: ALERT_TYPES, required: true },
    severity: { type: String, enum: ['critical', 'warning', 'info'], required: true },
    title: { type: String, required: true },
    description: { type: String, default: '' },
    recommendation: { type: String, default: '' },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', default: null },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
    isRead: { type: Boolean, default: false },
    resolvedAt: { type: Date, default: null },
    timestamp: { type: Date, default: Date.now },
  },
  { timestamps: true },
);

toClient(alertSchema, (ret) => {
  ret.productId = ret.product ? String(ret.product) : null;
  ret.supplierId = ret.supplier ? String(ret.supplier) : null;
  delete ret.product;
  delete ret.supplier;
  delete ret.key;
});

export default mongoose.model('Alert', alertSchema);
