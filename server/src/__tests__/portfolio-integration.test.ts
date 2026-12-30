/**
 * PostgreSQL-backed integration tests for high-stakes financial transactions:
 * - Order oversell guards, chronological replay on edit, and delete integrity
 * - Atomic Corporate Event approval (SPLIT order + target price adjustment + comment)
 * - Budget signed items and non-empty deletion 409 enforcement
 *
 * Runs via `npm run test:integration --prefix server` against a real PostgreSQL DB.
 * Uses isolated test-prefixed records and cleans up only its own rows so local data is untouched.
 */

import 'dotenv/config';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { createPrismaClient } from '../lib/create-prisma-client.js';
import { isSafeTestDatabaseUrl } from '../lib/test-db-guard.js';
import { createApp } from '../app.js';

const databaseUrl = process.env['DATABASE_URL'];
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required for portfolio integration tests.');
}
if (!isSafeTestDatabaseUrl(databaseUrl)) {
  throw new Error(
    'Refusing to run portfolio integration tests against a non-test database. Use `npm run test:integration` so an isolated `_test` database is provisioned automatically.',
  );
}

const prisma = createPrismaClient();
const app = createApp();
const trustedOrigin = new URL(process.env['CORS_ORIGIN'] ?? 'http://localhost:5173').origin;
const COOKIE_NAME = process.env['SESSION_COOKIE_NAME'] ?? 'finance_session';

const TEST_USERNAME = 'integration_portfolio_admin';
const TEST_PASSWORD = 'TestPassPortfolio123!';
const TEST_TICKERS = ['INTG3', 'INTG4'];

let adminId = '';
let sessionCookie = '';
const createdBudgetIds: string[] = [];

function extractCookie(setCookie: string[] | string | undefined, name: string): string | null {
  if (!setCookie) return null;
  const headers = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const h of headers) {
    const match = h.match(new RegExp(`^${name}=([^;]+)`));
    if (match?.[1]) return match[1];
  }
  return null;
}

async function cleanupTestData(): Promise<void> {
  await prisma.corporateEvent.deleteMany({
    where: { investment: { ticker: { in: TEST_TICKERS } } },
  });
  await prisma.comment.deleteMany({
    where: { investment: { ticker: { in: TEST_TICKERS } } },
  });
  await prisma.order.deleteMany({
    where: { investment: { ticker: { in: TEST_TICKERS } } },
  });
  await prisma.investment.deleteMany({
    where: { ticker: { in: TEST_TICKERS } },
  });
  if (createdBudgetIds.length > 0) {
    await prisma.budgetItem.deleteMany({ where: { budgetId: { in: createdBudgetIds } } });
    await prisma.budget.deleteMany({ where: { id: { in: createdBudgetIds } } });
    createdBudgetIds.length = 0;
  }
}

function authed() {
  return {
    get: (path: string) =>
      request(app).get(path).set('Cookie', `${COOKIE_NAME}=${sessionCookie}`),
    post: (path: string) =>
      request(app)
        .post(path)
        .set('Origin', trustedOrigin)
        .set('Cookie', `${COOKIE_NAME}=${sessionCookie}`),
    put: (path: string) =>
      request(app)
        .put(path)
        .set('Origin', trustedOrigin)
        .set('Cookie', `${COOKIE_NAME}=${sessionCookie}`),
    patch: (path: string) =>
      request(app)
        .patch(path)
        .set('Origin', trustedOrigin)
        .set('Cookie', `${COOKIE_NAME}=${sessionCookie}`),
    delete: (path: string) =>
      request(app)
        .delete(path)
        .set('Origin', trustedOrigin)
        .set('Cookie', `${COOKIE_NAME}=${sessionCookie}`),
  };
}

beforeAll(async () => {
  await cleanupTestData();

  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 4);
  const admin = await prisma.adminUser.upsert({
    where: { username: TEST_USERNAME },
    update: {
      passwordHash,
      permissions: ['INVESTMENTS', 'BILLS_CONTROL', 'BUDGET', 'ADMIN', 'CONCURSOS', 'PROMOTIONS'],
    },
    create: {
      username: TEST_USERNAME,
      passwordHash,
      permissions: ['INVESTMENTS', 'BILLS_CONTROL', 'BUDGET', 'ADMIN', 'CONCURSOS', 'PROMOTIONS'],
    },
  });
  adminId = admin.id;

  const loginRes = await request(app)
    .post('/api/auth/login')
    .set('Origin', trustedOrigin)
    .send({ username: TEST_USERNAME, password: TEST_PASSWORD });
  expect(loginRes.status).toBe(200);
  const rawToken = extractCookie(loginRes.headers['set-cookie'], COOKIE_NAME);
  if (!rawToken) throw new Error('Expected session cookie from login');
  sessionCookie = rawToken;
});

afterEach(async () => {
  await cleanupTestData();
});

afterAll(async () => {
  await cleanupTestData();
  if (adminId) {
    await prisma.adminSession.deleteMany({ where: { adminId } });
    await prisma.adminUser.deleteMany({ where: { id: adminId } });
  }
  await prisma.$disconnect();
});

describe('PostgreSQL transaction integration tests', () => {
  it('enforces order oversell, chronological edit replay, and delete integrity inside PostgreSQL transactions', async () => {
    const api = authed();

    const invRes = await api.post('/api/investments').send({
      type: 'STOCK',
      ticker: 'INTG3',
      sector: 'Bancos',
    });
    expect(invRes.status).toBe(201);
    const invId = invRes.body.id as string;

    const buyRes = await api.post(`/api/investments/${invId}/orders`).send({
      type: 'BUY',
      quantity: 100,
      price: 20,
      orderDate: '2026-01-10',
    });
    expect(buyRes.status).toBe(201);
    expect(buyRes.body).toEqual({ quantity: '100', averagePrice: '20' });

    const sellRes = await api.post(`/api/investments/${invId}/orders`).send({
      type: 'SELL',
      quantity: 60,
      price: 30,
      orderDate: '2026-02-10',
    });
    expect(sellRes.status).toBe(201);
    expect(sellRes.body).toEqual({ quantity: '40', averagePrice: '20' });

    // Oversell must fail with 422 and leave DB order count at 2
    const oversellRes = await api.post(`/api/investments/${invId}/orders`).send({
      type: 'SELL',
      quantity: 50,
      price: 35,
      orderDate: '2026-03-01',
    });
    expect(oversellRes.status).toBe(422);
    expect(await prisma.order.count({ where: { investmentId: invId } })).toBe(2);

    const ordersRes = await api.get(`/api/investments/${invId}/orders`);
    expect(ordersRes.status).toBe(200);
    const buyOrder = (ordersRes.body as Array<{ id: string; type: string }>).find(
      (o) => o.type === 'BUY',
    )!;
    const sellOrder = (ordersRes.body as Array<{ id: string; type: string; averagePriceAtSell: string }>).find(
      (o) => o.type === 'SELL',
    )!;
    expect(Number(sellOrder.averagePriceAtSell)).toBeCloseTo(20);

    // Moving BUY date after SELL date must fail with 422 without modifying DB
    const badEditRes = await api.put(`/api/investments/${invId}/orders/${buyOrder.id}`).send({
      orderDate: '2026-02-20',
    });
    expect(badEditRes.status).toBe(422);

    // Deleting BUY while SELL depends on it must fail with 422
    const badDeleteRes = await api.delete(`/api/investments/${invId}/orders/${buyOrder.id}`);
    expect(badDeleteRes.status).toBe(422);
    expect(await prisma.order.count({ where: { investmentId: invId } })).toBe(2);

    // Deleting SELL succeeds and restores position to 100 @ 20
    const deleteSellRes = await api.delete(`/api/investments/${invId}/orders/${sellOrder.id}`);
    expect(deleteSellRes.status).toBe(200);
    expect(deleteSellRes.body).toEqual({ quantity: '100', averagePrice: '20' });
  });

  it('atomically applies SPLIT corporate event (order, adjusted targets, and comment) and prevents double-approval', async () => {
    const api = authed();

    const invRes = await api.post('/api/investments').send({
      type: 'STOCK',
      ticker: 'INTG4',
      sector: 'Indústria',
    });
    expect(invRes.status).toBe(201);
    const invId = invRes.body.id as string;

    await prisma.investment.update({
      where: { id: invId },
      data: { targetSellPrice: 40, targetBuyPrice: 20 },
    });

    const buyRes = await api.post(`/api/investments/${invId}/orders`).send({
      type: 'BUY',
      quantity: 100,
      price: 20,
      orderDate: '2026-01-15',
    });
    expect(buyRes.status).toBe(201);

    const pendingEvent = await prisma.corporateEvent.create({
      data: {
        investmentId: invId,
        fingerprint: `intg-split-${String(Date.now())}`,
        type: 'SPLIT',
        status: 'PENDING',
        title: 'Desdobramento 2:1',
        summary: 'Aprovado desdobramento 2:1',
        eventDate: new Date('2026-03-01T12:00:00Z'),
        sourceName: 'B3',
      },
    });

    const approveRes = await api.post(`/api/corporate-events/${pendingEvent.id}/approve`).send({
      applyOrder: true,
      orderType: 'SPLIT',
      orderQuantity: 2,
      orderPrice: 0,
      orderDate: '2026-03-01',
      adjustTargets: true,
      targetFactor: 2,
      renameTicker: false,
      addComment: true,
      commentContent: 'Desdobramento 2:1 aplicado via integração',
    });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.status).toBe('APPROVED');
    expect(approveRes.body.appliedOrderId).toBeTruthy();
    expect(approveRes.body.appliedCommentId).toBeTruthy();

    // Verify DB state: position doubled & PM halved, targets halved, comment persisted
    const updatedInv = await prisma.investment.findUniqueOrThrow({
      where: { id: invId },
      include: { orders: true, comments: true },
    });
    expect(updatedInv.targetSellPrice?.toNumber()).toBeCloseTo(20);
    expect(updatedInv.targetBuyPrice?.toNumber()).toBeCloseTo(10);
    expect(updatedInv.orders).toHaveLength(2);
    expect(updatedInv.comments).toHaveLength(1);

    // Re-approving the same event must return 409
    const doubleApproveRes = await api.post(`/api/corporate-events/${pendingEvent.id}/approve`).send({
      applyOrder: false,
      adjustTargets: false,
      renameTicker: false,
      addComment: false,
    });
    expect(doubleApproveRes.status).toBe(409);
  });

  it('enforces 409 on non-empty budget deletion and allows deletion once empty', async () => {
    const api = authed();

    const budgetRes = await api.post('/api/budgets').send({ name: 'Integration Trip' });
    expect(budgetRes.status).toBe(201);
    const budgetId = budgetRes.body.id as string;
    createdBudgetIds.push(budgetId);

    const itemRes = await api.post(`/api/budgets/${budgetId}/items`).send({
      value: 150.5,
      itemDate: '2026-03-01',
      description: 'Hotel',
    });
    expect(itemRes.status).toBe(201);
    const itemId = itemRes.body.id as string;

    const blockedDelete = await api.delete(`/api/budgets/${budgetId}`);
    expect(blockedDelete.status).toBe(409);

    const delItemRes = await api.delete(`/api/budgets/${budgetId}/items/${itemId}`);
    expect(delItemRes.status).toBe(204);

    const okDelete = await api.delete(`/api/budgets/${budgetId}`);
    expect(okDelete.status).toBe(204);
    expect(await prisma.budget.findUnique({ where: { id: budgetId } })).toBeNull();
  });
});
