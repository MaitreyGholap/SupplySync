import { Router } from 'express';
import Alert from '../models/Alert.js';
import { asyncHandler, HttpError } from '../middleware/error.js';

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const alerts = await Alert.find({ resolvedAt: null }).sort({ timestamp: -1 }).limit(200);
    res.json(alerts.map((a) => a.toJSON()));
  }),
);

// Marking read is allowed for every role: it only changes the reader's inbox state.
router.patch(
  '/:id/read',
  asyncHandler(async (req, res) => {
    const alert = await Alert.findByIdAndUpdate(req.params.id, { isRead: true }, { new: true });
    if (!alert) throw new HttpError(404, 'Alert not found');
    res.json({ success: true });
  }),
);

export default router;
