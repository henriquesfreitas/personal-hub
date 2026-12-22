import { Router, type Request, type Response } from 'express';
import { prisma } from '../lib/prisma-client.js';
import { parseOrThrow, parseUuidParam } from '../lib/validation.js';
import { createCommentService } from '../services/comment-service.js';
import { createCommentSchema, updateCommentSchema } from '../validators/comment-validator.js';

/**
 * Comments router mounted at `/api/investments` behind `requirePermission('INVESTMENTS')`.
 */
export function createCommentRouter(): Router {
  const router = Router();
  const service = createCommentService(prisma);

  router.get('/comment-dates', async (_req: Request, res: Response) => {
    res.json(await service.listLatestCommentDates());
  });

  router.get('/:id/comments', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    res.json(await service.listComments(id));
  });

  router.post('/:id/comments', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const data = parseOrThrow(createCommentSchema, req.body);
    res.status(201).json(await service.createComment(id, data));
  });

  router.put('/:id/comments/:commentId', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const commentId = parseUuidParam(req.params['commentId'], 'commentId');
    const data = parseOrThrow(updateCommentSchema, req.body);
    res.json(await service.updateComment(id, commentId, data));
  });

  router.delete('/:id/comments/:commentId', async (req: Request, res: Response) => {
    const id = parseUuidParam(req.params['id'], 'id');
    const commentId = parseUuidParam(req.params['commentId'], 'commentId');
    await service.deleteComment(id, commentId);
    res.status(204).send();
  });

  return router;
}
