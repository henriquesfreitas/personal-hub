import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import { createBillService } from '../services/bill-service.js';
import {
  createBillSchema,
  settlementPaidSchema,
  updatePaidSchema,
  yearMonthSchema,
} from '../validators/bill-validator.js';

/**
 * Bills Control router mounted at `/api/bills` behind `requirePermission('BILLS_CONTROL')`.
 */
export function createBillRouter(): Router {
  const router = Router();
  const service = createBillService(prisma);

  router.get('/', async (_req: Request, res: Response) => {
    res.json(await service.listBills());
  });

  router.get('/settlements', async (_req: Request, res: Response) => {
    res.json(await service.listSettlements());
  });

  router.patch('/settlements/:month', async (req: Request, res: Response) => {
    const month = parseOrThrow(yearMonthSchema, req.params['month'], 'Month must use YYYY-MM format');
    const data = parseOrThrow(settlementPaidSchema, req.body);
    res.json(await service.upsertSettlement(month, data.settlementPaid));
  });

  router.post('/', async (req: Request, res: Response) => {
    const data = parseOrThrow(createBillSchema, req.body);
    res.status(201).json(await service.createBill(data));
  });

  router.put('/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(createBillSchema, req.body);
    res.json(await service.updateBill(id, data));
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    await service.deleteBill(id);
    res.status(204).end();
  });

  router.patch('/:id/paid', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(updatePaidSchema, req.body);
    res.json(await service.updatePaid(id, data.isPaid));
  });

  return router;
}
