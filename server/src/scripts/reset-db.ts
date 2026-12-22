/**
 * DB reset script — deletes all investments and their dependent records in FK order.
 * Run directly: npx tsx src/scripts/reset-db.ts
 */
import 'dotenv/config';
import { createPrismaClient } from '../lib/create-prisma-client.js';

async function main(): Promise<void> {
  const prisma = createPrismaClient();
  try {
    const [events, comments, orders, investments] = await prisma.$transaction([
      prisma.corporateEvent.deleteMany({}),
      prisma.comment.deleteMany({}),
      prisma.order.deleteMany({}),
      prisma.investment.deleteMany({}),
    ]);
    console.log(
      `Deleted ${String(events.count)} corporate events, ${String(comments.count)} comments, ` +
        `${String(orders.count)} orders, and ${String(investments.count)} investments.`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error('Reset failed:', err);
  process.exit(1);
});
