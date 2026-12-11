import mongoose from 'mongoose';
import PurchaseOrder from '../models/PurchaseOrder.js';
import Product from '../models/Product.js';
import Supplier from '../models/Supplier.js';

const DAY_MS = 86_400_000;

// Reliability and lead time come only from orders that were actually received.
export async function computeSupplierMetrics(supplierId) {
  const id = new mongoose.Types.ObjectId(String(supplierId));
  const [orders, productsSupplied] = await Promise.all([
    PurchaseOrder.find({ supplier: id, status: 'received' }, { orderedAt: 1, expectedAt: 1, receivedAt: 1 }).lean(),
    Product.countDocuments({ supplier: id }),
  ]);

  const totalOrders = orders.length;
  const onTimeDelivery = orders.filter((o) => o.receivedAt <= o.expectedAt).length;
  const leadDays = orders.map((o) => (o.receivedAt - o.orderedAt) / DAY_MS);
  const avgLeadDays = totalOrders ? Math.round((leadDays.reduce((s, d) => s + d, 0) / totalOrders) * 10) / 10 : 0;

  return {
    deliveryReliability: totalOrders ? Math.round((onTimeDelivery / totalOrders) * 100) : 0,
    avgLeadDays,
    totalOrders,
    onTimeDelivery,
    productsSupplied,
  };
}

export async function refreshSupplierMetrics(supplierId) {
  const suppliers = supplierId ? [{ _id: supplierId }] : await Supplier.find({}, { _id: 1 }).lean();
  for (const s of suppliers) {
    const metrics = await computeSupplierMetrics(s._id);
    await Supplier.updateOne({ _id: s._id }, { metrics });
  }
}
