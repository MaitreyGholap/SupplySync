import { Router } from 'express';
import { z } from 'zod';
import Supplier from '../models/Supplier.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler, HttpError } from '../middleware/error.js';
import { canWrite } from '../middleware/auth.js';
import { refreshSupplierMetrics } from '../services/supplierMetrics.js';

const router = Router();

const fields = {
  name: z.string().trim().min(1),
  contact: z.string().trim().optional(),
  email: z.string().trim().email().optional().or(z.literal('')),
  phone: z.string().trim().optional(),
  location: z.string().trim().optional(),
  rating: z.coerce.number().min(0).max(5).optional(),
  quotedLeadDays: z.coerce.number().min(0).optional(),
};

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const suppliers = await Supplier.find().sort({ name: 1 });
    res.json(suppliers.map((s) => s.toJSON()));
  }),
);

router.post(
  '/',
  canWrite,
  validate(z.object(fields)),
  asyncHandler(async (req, res) => {
    const supplier = await Supplier.create(req.body);
    res.status(201).json(supplier.toJSON());
  }),
);

router.put(
  '/:id',
  canWrite,
  validate(z.object(fields).partial()),
  asyncHandler(async (req, res) => {
    const supplier = await Supplier.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!supplier) throw new HttpError(404, 'Supplier not found');
    res.json(supplier.toJSON());
  }),
);

router.post(
  '/refresh-metrics',
  canWrite,
  asyncHandler(async (req, res) => {
    await refreshSupplierMetrics();
    res.json({ success: true });
  }),
);

export default router;
