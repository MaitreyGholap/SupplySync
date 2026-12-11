import { Router } from 'express';
import Forecast from '../models/Forecast.js';
import { asyncHandler, HttpError } from '../middleware/error.js';
import { canWrite } from '../middleware/auth.js';
import { runForecasts } from '../services/forecastService.js';
import { runAlertEngine } from '../services/alertEngine.js';

const router = Router();

router.post(
  '/run',
  canWrite,
  asyncHandler(async (req, res) => {
    const forecast = await runForecasts();
    const alerts = await runAlertEngine();
    res.json({ ...forecast, alerts });
  }),
);

router.get(
  '/:productId',
  asyncHandler(async (req, res) => {
    const forecast = await Forecast.findOne({ product: req.params.productId });
    if (!forecast) throw new HttpError(404, 'No forecast for this product yet');
    res.json(forecast.toJSON());
  }),
);

export default router;
