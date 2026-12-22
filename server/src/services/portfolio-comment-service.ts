import type { PrismaClient } from '../generated/prisma/client.js';
import { isPrismaErrorCode, NotFoundError } from '../lib/errors.js';
import type { PortfolioCommentInput, PortfolioCommentRecord } from '../types/portfolio-comment.js';

function toRecord(row: {
  id: string;
  content: string;
  createdAt: Date;
  updatedAt: Date;
}): PortfolioCommentRecord {
  return {
    id: row.id,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface PortfolioCommentService {
  listComments(): Promise<PortfolioCommentRecord[]>;
  createComment(input: PortfolioCommentInput): Promise<PortfolioCommentRecord>;
  updateComment(id: string, input: PortfolioCommentInput): Promise<PortfolioCommentRecord>;
  deleteComment(id: string): Promise<void>;
}

export function createPortfolioCommentService(db: PrismaClient): PortfolioCommentService {
  return {
    async listComments(): Promise<PortfolioCommentRecord[]> {
      const rows = await db.portfolioComment.findMany({ orderBy: { createdAt: 'desc' } });
      return rows.map(toRecord);
    },

    async createComment(input: PortfolioCommentInput): Promise<PortfolioCommentRecord> {
      const row = await db.portfolioComment.create({ data: { content: input.content } });
      return toRecord(row);
    },

    async updateComment(id: string, input: PortfolioCommentInput): Promise<PortfolioCommentRecord> {
      try {
        const row = await db.portfolioComment.update({
          where: { id },
          data: { content: input.content },
        });
        return toRecord(row);
      } catch (error: unknown) {
        if (isPrismaErrorCode(error, 'P2025')) {
          throw new NotFoundError('Portfolio comment not found');
        }
        throw error;
      }
    },

    async deleteComment(id: string): Promise<void> {
      try {
        await db.portfolioComment.delete({ where: { id } });
      } catch (error: unknown) {
        if (isPrismaErrorCode(error, 'P2025')) {
          throw new NotFoundError('Portfolio comment not found');
        }
        throw error;
      }
    },
  };
}
