import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import { createPortfolioCommentService } from '../services/portfolio-comment-service.js';
import { portfolioCommentSchema } from '../validators/portfolio-comment-validator.js';

/**
 * Portfolio plan comments router mounted at `/api/investments/plan-comments`
 * behind `requirePermission('INVESTMENTS')`.
 */
export function createPortfolioCommentRouter(): Router {
  const router = Router();
  const service = createPortfolioCommentService(prisma);

  router.get('/', async (_req: Request, res: Response) => {
    res.json(await service.listComments());
  });

  router.post('/', async (req: Request, res: Response) => {
    const data = parseOrThrow(portfolioCommentSchema, req.body);
    res.status(201).json(await service.createComment(data));
  });

  router.put('/:commentId', async (req: Request, res: Response) => {
    const commentId = parseUuidParam(req.params['commentId'], 'commentId');
    const data = parseOrThrow(portfolioCommentSchema, req.body);
    res.json(await service.updateComment(commentId, data));
  });

  router.delete('/:commentId', async (req: Request, res: Response) => {
    const commentId = parseUuidParam(req.params['commentId'], 'commentId');
    await service.deleteComment(commentId);
    res.status(204).send();
  });

  return router;
}
