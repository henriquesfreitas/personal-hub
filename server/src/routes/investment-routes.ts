import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import { createInvestmentService } from '../services/investment-service.js';
import {
  createFixedIncomeInvestmentSchema,
  createInvestmentSchema,
  createTreasuryInvestmentSchema,
  updateCorporateEventMonitoringSchema,
  updateCurrentValueSchema,
  updateInvestmentRecommendationSchema,
  updateSectorSchema,
  updateTargetPricesSchema,
} from '../validators/investment-validator.js';

const ALLOWED_PRICE_HISTORY_RANGES = ['1D', '5D', '1M', '6M', 'YTD', '1Y', '5Y', 'Max'] as const;

/**
 * Investments router mounted at `/api/investments` behind `requirePermission('INVESTMENTS')`.
 */
export function createInvestmentRouter(): Router {
  const router = Router();
  const service = createInvestmentService(prisma);

  router.get('/active-data', async (_req: Request, res: Response) => {
    res.json(await service.listActiveInvestmentRecords());
  });

  router.get('/quotes', async (_req: Request, res: Response) => {
    res.json(await service.listActiveInvestmentQuotes());
  });

  router.get('/archived', async (_req: Request, res: Response) => {
    res.json(await service.listArchivedInvestments());
  });

  router.get('/:id/price-history', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const requestedRange = req.query['range'];
    const range =
      typeof requestedRange === 'string' &&
      ALLOWED_PRICE_HISTORY_RANGES.includes(requestedRange as (typeof ALLOWED_PRICE_HISTORY_RANGES)[number])
        ? (requestedRange as (typeof ALLOWED_PRICE_HISTORY_RANGES)[number])
        : '1Y';
    res.json(await service.getPriceHistory(id, range));
  });

  router.get('/', async (_req: Request, res: Response) => {
    res.json(await service.listActiveInvestments());
  });

  router.post('/', async (req: Request, res: Response) => {
    const { type } = (req.body ?? {}) as { type?: unknown };

    if (type === 'TREASURY') {
      const data = parseOrThrow(createTreasuryInvestmentSchema, req.body);
      res.status(201).json(await service.createTreasuryInvestment(data));
      return;
    }

    if (type === 'FIXED_INCOME') {
      const data = parseOrThrow(createFixedIncomeInvestmentSchema, req.body);
      res.status(201).json(await service.createFixedIncomeInvestment(data));
      return;
    }

    const data = parseOrThrow(createInvestmentSchema, req.body);
    res.status(201).json(await service.createInvestment(data));
  });

  router.patch('/:id/archive', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.archiveInvestment(id));
  });

  router.put('/:id', (_req: Request, res: Response) => {
    res.status(405).json({
      error:
        'PUT method not allowed. Investments are now order-derived and cannot be manually updated',
    });
  });

  router.patch('/:id/target-prices', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updateTargetPricesSchema, req.body);
    res.json(await service.updateTargetPrices(id, data));
  });

  router.patch('/:id/current-value', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updateCurrentValueSchema, req.body);
    res.json(await service.updateCurrentValue(id, data));
  });

  router.patch('/:id/sector', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updateSectorSchema, req.body);
    res.json(await service.updateSector(id, data.sector));
  });

  router.patch('/:id/recommendation', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updateInvestmentRecommendationSchema, req.body);
    res.json(await service.updateRecommendation(id, data));
  });

  router.patch('/:id/corporate-event-monitoring', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updateCorporateEventMonitoringSchema, req.body);
    res.json(await service.updateCorporateEventMonitoring(id, data));
  });

  return router;
}
