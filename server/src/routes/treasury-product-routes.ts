import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma-client.js';
import { createTreasuryProductService } from '../services/treasury-product-service.js';

/**
 * Treasury products router mounted at `/api/treasury-products`
 * behind `requirePermission('INVESTMENTS')`.
 */
export function createTreasuryProductRouter(): Router {
  const router = Router();
  const service = createTreasuryProductService(prisma);

  router.get('/', async (_req: Request, res: Response) => {
    res.json(await service.listProducts());
  });

  return router;
}
