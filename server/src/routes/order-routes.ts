import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import { createOrderService } from '../services/order-service.js';
import type { CreateOrderInput, UpdateOrderInput } from '../types/order.js';
import { createOrderSchema, updateOrderSchema } from '../validators/order-validator.js';

/**
 * Nested investment-orders router mounted at `/api/investments`
 * behind `requirePermission('INVESTMENTS')`.
 */
export function createInvestmentOrderRouter(): Router {
  const router = Router();
  const service = createOrderService(prisma);

  router.post('/:id/orders', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(createOrderSchema, req.body) as CreateOrderInput;
    res.status(201).json(await service.createOrder(id, data));
  });

  router.get('/:id/orders', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.listOrders(id));
  });

  router.put('/:id/orders/:orderId', async (req: Request, res: Response) => {
    const investmentId = parseUuidParam(req.params['id'], 'id');
    const orderId = parseUuidParam(req.params['orderId'], 'orderId');
    const data = parseOrThrow(updateOrderSchema, req.body) as UpdateOrderInput;
    res.json(await service.updateOrder(investmentId, orderId, data));
  });

  router.delete('/:id/orders/:orderId', async (req: Request, res: Response) => {
    const investmentId = parseUuidParam(req.params['id'], 'id');
    const orderId = parseUuidParam(req.params['orderId'], 'orderId');
    res.json(await service.deleteOrder(investmentId, orderId));
  });

  return router;
}

/**
 * Top-level orders router mounted at `/api/orders` behind `requirePermission('INVESTMENTS')`.
 */
export function createOrdersRouter(): Router {
  const router = Router();
  const service = createOrderService(prisma);

  router.get('/', async (_req: Request, res: Response) => {
    res.json(await service.listAllOrders());
  });

  return router;
}
