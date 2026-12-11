import { Router } from 'express';
import { z } from 'zod';
import Product, { CATEGORIES, WAREHOUSES } from '../models/Product.js';
import StockMovement from '../models/StockMovement.js';
import Forecast from '../models/Forecast.js';
import Alert from '../models/Alert.js';
import PurchaseOrder from '../models/PurchaseOrder.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler, HttpError } from '../middleware/error.js';
import { canWrite } from '../middleware/auth.js';
import { refreshAlerts } from '../services/alertEngine.js';

const router = Router();

const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'must be a valid id');

const productFields = {
  name: z.string().trim().min(1),
  sku: z.string().trim().min(1),
  category: z.enum(CATEGORIES),
  quantity: z.coerce.number().int().min(0),
  minStock: z.coerce.number().int().min(0),
  maxStock: z.coerce.number().int().min(1),
  price: z.coerce.number().min(0),
  warehouse: z.enum(WAREHOUSES).optional(),
  supplierId: objectId.nullable().optional(),
};

const minBelowMax = (p) => p.minStock === undefined || p.maxStock === undefined || p.minStock <= p.maxStock;
const rangeMessage = { message: 'minStock cannot be greater than maxStock', path: ['minStock'] };

const createSchema = z.object(productFields).refine(minBelowMax, rangeMessage);
// expectedQuantity = the stock the editor saw; a quantity edit based on stale stock is refused.
const updateSchema = z
  .object({ ...productFields, expectedQuantity: z.coerce.number().int().min(0).optional() })
  .partial()
  .refine(minBelowMax, rangeMessage);

const movementSchema = z.object({
  type: z.enum(['in', 'out', 'adjust']),
  quantity: z.coerce.number().int(),
  reference: z.string().trim().max(200).optional(),
});

function toDoc({ supplierId, ...rest }) {
  return supplierId === undefined ? rest : { ...rest, supplier: supplierId };
}

async function findOr404(id) {
  const product = await Product.findById(id);
  if (!product) throw new HttpError(404, 'Product not found');
  return product;
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const products = await Product.find().sort({ sku: 1 });
    res.json(products.map((p) => p.toJSON()));
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json((await findOr404(req.params.id)).toJSON());
  }),
);

router.post(
  '/',
  canWrite,
  validate(createSchema),
  asyncHandler(async (req, res) => {
    const product = await Product.create(toDoc(req.body));
    if (product.quantity > 0) {
      await StockMovement.create({ product: product._id, type: 'in', quantity: product.quantity, date: new Date(), reference: 'Opening stock' });
    }
    await refreshAlerts();
    res.status(201).json(product.toJSON());
  }),
);

router.put(
  '/:id',
  canWrite,
  validate(updateSchema),
  asyncHandler(async (req, res) => {
    const { quantity, expectedQuantity, ...fields } = req.body;
    const product = await findOr404(req.params.id);
    product.set(toDoc(fields));
    if (product.minStock > product.maxStock) throw new HttpError(400, rangeMessage.message);

    if (quantity !== undefined) {
      // Conditional write: only applies if stock is still what the editor saw, then logs the change.
      const expected = expectedQuantity ?? product.quantity;
      const { matchedCount } = await Product.updateOne({ _id: product._id, quantity: expected }, { $set: { quantity } });
      if (!matchedCount) throw new HttpError(409, 'Stock changed since you opened this product. Reload and try again.');
      if (quantity !== expected) {
        await StockMovement.create({ product: product._id, type: 'adjust', quantity: quantity - expected, date: new Date(), reference: 'Manual stock edit' });
      }
    }
    await product.save();
    await refreshAlerts();
    res.json((await Product.findById(product._id)).toJSON());
  }),
);

router.delete(
  '/:id',
  canWrite,
  asyncHandler(async (req, res) => {
    const product = await findOr404(req.params.id);
    // Received purchase orders stay: they are the supplier's delivery history.
    await Promise.all([
      StockMovement.deleteMany({ product: product._id }),
      Forecast.deleteMany({ product: product._id }),
      Alert.deleteMany({ product: product._id }),
      PurchaseOrder.updateMany({ product: product._id, status: 'open' }, { status: 'cancelled' }),
    ]);
    await product.deleteOne();
    res.json({ success: true });
  }),
);

// Records a stock change. Outbound uses a conditional update so concurrent requests
// can never take stock below zero.
router.post(
  '/:id/movements',
  canWrite,
  validate(movementSchema),
  asyncHandler(async (req, res) => {
    const { type, quantity, reference } = req.body;
    if (type !== 'adjust' && quantity <= 0) throw new HttpError(400, 'quantity must be positive');
    await findOr404(req.params.id);

    let filter = { _id: req.params.id };
    let update;
    if (type === 'in') update = { $inc: { quantity }, $set: { lastRestocked: new Date() } };
    if (type === 'out') {
      filter = { ...filter, quantity: { $gte: quantity } };
      update = { $inc: { quantity: -quantity } };
    }
    if (type === 'adjust') {
      filter = { ...filter, quantity: { $gte: -quantity } };
      update = { $inc: { quantity } };
    }

    const product = await Product.findOneAndUpdate(filter, update, { new: true });
    if (!product) throw new HttpError(400, 'Not enough stock for this movement');

    const movement = await StockMovement.create({ product: product._id, type, quantity, reference });
    await refreshAlerts();
    res.status(201).json({ product: product.toJSON(), movement: movement.toJSON() });
  }),
);

export default router;
