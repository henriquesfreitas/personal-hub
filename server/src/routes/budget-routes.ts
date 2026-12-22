import { Router, type Request, type Response } from 'express';
import { ForbiddenError, UnauthorizedError } from '../lib/errors.js';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import { createBudgetService } from '../services/budget-service.js';
import { budgetItemSchema, createBudgetSchema } from '../validators/budget-validator.js';

function requireAdminId(req: Request): string {
  if (!req.adminId) {
    throw new UnauthorizedError('Authentication required');
  }
  return req.adminId;
}

function hasAdminPermission(req: Request): boolean {
  return req.permissions?.includes('ADMIN') ?? false;
}

/**
 * Budgets router mounted at `/api/budgets` behind `requirePermission('BUDGET')`.
 */
export function createBudgetRouter(): Router {
  const router = Router();
  const service = createBudgetService(prisma);

  router.get('/users', async (req: Request, res: Response) => {
    if (!hasAdminPermission(req)) {
      throw new ForbiddenError('Permission denied');
    }
    res.json(await service.listUsersWithBudgets());
  });

  router.get('/', async (req: Request, res: Response) => {
    res.json(await service.listBudgets(requireAdminId(req)));
  });

  router.post('/', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const data = parseOrThrow(createBudgetSchema, req.body);
    res.status(201).json(await service.createBudget(ownerId, data));
  });

  router.put('/:budgetId', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const budgetId = parseUuidParam(req.params['budgetId'], 'budgetId');
    const data = parseOrThrow(createBudgetSchema, req.body);
    res.json(await service.updateBudget(budgetId, ownerId, hasAdminPermission(req), data));
  });

  router.delete('/:budgetId', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const budgetId = parseUuidParam(req.params['budgetId'], 'budgetId');
    await service.deleteBudget(budgetId, ownerId, hasAdminPermission(req));
    res.status(204).end();
  });

  router.get('/:budgetId', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const budgetId = parseUuidParam(req.params['budgetId'], 'budgetId');
    res.json(await service.getBudget(budgetId, ownerId, hasAdminPermission(req)));
  });

  router.post('/:budgetId/items', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const budgetId = parseUuidParam(req.params['budgetId'], 'budgetId');
    const data = parseOrThrow(budgetItemSchema, req.body);
    res.status(201).json(await service.createItem(budgetId, ownerId, hasAdminPermission(req), data));
  });

  router.put('/:budgetId/items/:itemId', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const budgetId = parseUuidParam(req.params['budgetId'], 'budgetId');
    const itemId = parseUuidParam(req.params['itemId'], 'itemId');
    const data = parseOrThrow(budgetItemSchema, req.body);
    res.json(await service.updateItem(budgetId, itemId, ownerId, hasAdminPermission(req), data));
  });

  router.delete('/:budgetId/items/:itemId', async (req: Request, res: Response) => {
    const ownerId = requireAdminId(req);
    const budgetId = parseUuidParam(req.params['budgetId'], 'budgetId');
    const itemId = parseUuidParam(req.params['itemId'], 'itemId');
    await service.deleteItem(budgetId, itemId, ownerId, hasAdminPermission(req));
    res.status(204).end();
  });

  return router;
}
