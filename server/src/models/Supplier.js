import mongoose from 'mongoose';
import { toClient } from './plugins.js';

const supplierSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, unique: true },
    contact: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    phone: { type: String, trim: true },
    location: { type: String, trim: true },
    rating: { type: Number, min: 0, max: 5, default: 4 },
    // Base lead time the supplier quotes; actual lead times come from purchase orders.
    quotedLeadDays: { type: Number, min: 0, default: 5 },
    // Cached performance, recomputed from purchase orders by services/supplierMetrics.js
    metrics: {
      deliveryReliability: { type: Number, default: 0 },
      avgLeadDays: { type: Number, default: 0 },
      totalOrders: { type: Number, default: 0 },
      onTimeDelivery: { type: Number, default: 0 },
      productsSupplied: { type: Number, default: 0 },
    },
  },
  { timestamps: true },
);

supplierSchema.virtual('status').get(function status() {
  const { totalOrders, deliveryReliability } = this.metrics ?? {};
  if (!totalOrders) return 'active';
  return deliveryReliability < 85 ? 'warning' : 'active';
});

toClient(supplierSchema, (ret) => {
  Object.assign(ret, ret.metrics);
  delete ret.metrics;
});

export default mongoose.model('Supplier', supplierSchema);
