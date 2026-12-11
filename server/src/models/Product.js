import mongoose from 'mongoose';
import { toClient } from './plugins.js';

export const CATEGORIES = ['Electronics', 'Raw Materials', 'Packaging', 'Chemicals', 'Textiles', 'Food & Beverage'];
export const WAREHOUSES = ['Warehouse A - Mumbai', 'Warehouse B - Delhi', 'Warehouse C - Bangalore', 'Warehouse D - Chennai'];

export function stockStatus(quantity, minStock, maxStock) {
  if (quantity === 0) return 'out';
  if (quantity <= minStock) return 'low';
  if (quantity >= maxStock * 0.9) return 'overstock';
  return 'in-stock';
}

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    sku: { type: String, required: true, unique: true, uppercase: true, trim: true },
    category: { type: String, required: true, enum: CATEGORIES },
    quantity: { type: Number, required: true, min: 0 },
    minStock: { type: Number, required: true, min: 0 },
    maxStock: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 0 },
    warehouse: { type: String, enum: WAREHOUSES, default: WAREHOUSES[0] },
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', default: null },
    lastRestocked: { type: Date, default: null },
  },
  { timestamps: true },
);

productSchema.virtual('status').get(function status() {
  return stockStatus(this.quantity, this.minStock, this.maxStock);
});

toClient(productSchema, (ret) => {
  ret.supplierId = ret.supplier ? String(ret.supplier._id ?? ret.supplier) : null;
  delete ret.supplier;
  ret.lastRestocked = ret.lastRestocked ? new Date(ret.lastRestocked).toISOString().slice(0, 10) : null;
});

export default mongoose.model('Product', productSchema);
