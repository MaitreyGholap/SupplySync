import { Router } from 'express';
import { asyncHandler } from '../middleware/error.js';
import { dashboardSummary, analyticsSummary } from '../services/analytics.js';

export const dashboardRouter = Router().get(
  '/',
  asyncHandler(async (req, res) => res.json(await dashboardSummary())),
);

export const analyticsRouter = Router().get(
  '/',
  asyncHandler(async (req, res) => res.json(await analyticsSummary())),
);
