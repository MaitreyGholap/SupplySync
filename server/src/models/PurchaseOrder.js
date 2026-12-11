import mongoose from 'mongoose';
import { toClient } from './plugins.js';

const purchaseOrderSchema = new mongoose.Schema(
  {
    supplier: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    quantity: { type: Number, required: true, min: 1 },
    orderedAt: { type: Date, required: true, default: Date.now },
    expectedAt: { type: Date, required: true },
    receivedAt: { type: Date, default: null },
    status: { type: String, enum: ['open', 'received', 'cancelled'], default: 'open' },
  },
  { timestamps: true },
);

purchaseOrderSchema.index({ supplier: 1, status: 1 });
purchaseOrderSchema.index({ product: 1, status: 1 });

toClient(purchaseOrderSchema, (ret) => {
  ret.supplierId = String(ret.supplier?._id ?? ret.supplier);
  ret.productId = String(ret.product?._id ?? ret.product);
  delete ret.supplier;
  delete ret.product;
});

export default mongoose.model('PurchaseOrder', purchaseOrderSchema);
