import { Router } from 'express';
import { z } from 'zod';
import PurchaseOrder from '../models/PurchaseOrder.js';
import Product from '../models/Product.js';
import Supplier from '../models/Supplier.js';
import StockMovement from '../models/StockMovement.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler, HttpError } from '../middleware/error.js';
import { canWrite } from '../middleware/auth.js';
import { refreshSupplierMetrics } from '../services/supplierMetrics.js';
import { runAlertEngine } from '../services/alertEngine.js';

const router = Router();
const DAY_MS = 86_400_000;
const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a valid id');

const createSchema = z.object({
  productId: objectId,
  supplierId: objectId.optional(),
  quantity: z.coerce.number().int().min(1),
  expectedAt: z.coerce.date().optional(),
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = {};
    if (req.query.status) filter.status = String(req.query.status);
    if (req.query.supplierId) filter.supplier = String(req.query.supplierId);
    const orders = await PurchaseOrder.find(filter).sort({ orderedAt: -1 }).limit(500);
    res.json(orders.map((o) => o.toJSON()));
  }),
);

router.post(
  '/',
  canWrite,
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.body.productId);
    if (!product) throw new HttpError(404, 'Product not found');
    const supplierId = req.body.supplierId ?? product.supplier;
    if (!supplierId) throw new HttpError(400, 'This product has no supplier; choose one for the order');
    const supplier = await Supplier.findById(supplierId);
    if (!supplier) throw new HttpError(404, 'Supplier not found');

    const orderedAt = new Date();
    const expectedAt = req.body.expectedAt ?? new Date(orderedAt.getTime() + supplier.quotedLeadDays * DAY_MS);
    const order = await PurchaseOrder.create({
      supplier: supplier._id,
      product: product._id,
      quantity: req.body.quantity,
      orderedAt,
      expectedAt,
    });
    res.status(201).json(order.toJSON());
  }),
);

router.patch(
  '/:id/receive',
  canWrite,
  asyncHandler(async (req, res) => {
    const receivedAt = new Date();
    // Only an open order can be received; the status filter makes this safe to double-click.
    const order = await PurchaseOrder.findOneAndUpdate(
      { _id: req.params.id, status: 'open' },
      { status: 'received', receivedAt },
      { new: true },
    );
    if (!order) {
      const exists = await PurchaseOrder.exists({ _id: req.params.id });
      throw new HttpError(exists ? 409 : 404, exists ? 'Order is not open' : 'Order not found');
    }
    await Product.updateOne({ _id: order.product }, { $inc: { quantity: order.quantity }, $set: { lastRestocked: receivedAt } });
    await StockMovement.create({ product: order.product, type: 'in', quantity: order.quantity, date: receivedAt, reference: `PO ${order.id}` });
    await refreshSupplierMetrics(order.supplier);
    await runAlertEngine();
    res.json(order.toJSON());
  }),
);

export default router;
