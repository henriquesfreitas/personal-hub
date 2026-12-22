import { Router, type Request, type Response } from 'express';
import { BadRequestError } from '../lib/errors.js';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import {
  createPromotionCouponService,
  type PromotionCouponService,
} from '../services/promotions/promotion-coupon-service.js';
import {
  createPromotionService,
  type PromotionService,
} from '../services/promotions/promotion-service.js';
import {
  createPromotionSchema,
  markBoughtSchema,
  updatePromotionSchema,
} from '../validators/promotion-validators.js';

/**
 * Promotions router mounted at `/api/promotions` behind `requirePermission('PROMOTIONS')`.
 */
export function createPromotionRouter(
  service: PromotionService = createPromotionService({ db: prisma }),
  couponService: PromotionCouponService = createPromotionCouponService({ db: prisma }),
): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response) => {
    res.json(await service.listWatches());
  });

  router.post('/', async (req: Request, res: Response) => {
    const data = parseOrThrow(createPromotionSchema, req.body);
    res.status(201).json(await service.createWatch(data));
  });

  router.post('/check-all', async (_req: Request, res: Response) => {
    const results = await service.checkAllActiveWatches();
    res.json({
      checkedCount: results.length,
      watches: results.map((entry) => entry.watch),
    });
  });

  router.post('/check-coupons', async (_req: Request, res: Response) => {
    const summary = await couponService.syncCouponsForActiveWatches();
    const watches = await service.listWatches();
    res.json({
      checkedSources: summary.checkedSources,
      couponsFound: summary.couponsFound,
      matchedCount: summary.matchedCount,
      newMatchesCount: summary.newMatchesCount,
      aiStatus: summary.aiStatus,
      aiModel: summary.aiModel,
      limitations: summary.limitations,
      sourceLogs: summary.sourceLogs,
      watches,
    });
  });

  router.get('/:id/history', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const rawLimit = req.query['limit'];
    let limit = 50;
    if (typeof rawLimit === 'string' && rawLimit.trim() !== '') {
      const parsedLimit = Number(rawLimit);
      if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
        throw new BadRequestError('limit must be an integer between 1 and 200');
      }
      limit = parsedLimit;
    }
    res.json(await service.getWatchHistory(id, limit));
  });

  router.put('/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updatePromotionSchema, req.body);
    res.json(await service.updateWatch(id, data));
  });

  router.post('/:id/check', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.checkWatch(id));
  });

  router.post('/:id/bought', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(markBoughtSchema, req.body ?? {});
    res.json(await service.markBought(id, data));
  });

  router.post('/:id/archive', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.archiveWatch(id));
  });

  router.post('/:id/restore', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.restoreWatch(id));
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    await service.deleteWatch(id);
    res.status(204).send();
  });

  return router;
}
