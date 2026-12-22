import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { AppPermission } from '../generated/prisma/client.js';

const BUDGET_ID = '00000000-0000-4000-8000-000000000001';
const PRIVATE_BUDGET_ID = '00000000-0000-4000-8000-000000000002';
const SHARED_BUDGET_ID = '00000000-0000-4000-8000-000000000003';
const OTHER_BUDGET_ID = '00000000-0000-4000-8000-000000000004';
const ITEM_ID = '00000000-0000-4000-8000-000000000011';
const EXISTING_ITEM_ID = '00000000-0000-4000-8000-000000000012';

const fakePrisma = {
  adminUser: { findMany: vi.fn() },
  budget: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  budgetItem: {
    create: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
};

vi.mock('../lib/prisma-client.js', () => ({ prisma: fakePrisma }));

const { createBudgetRouter } = await import('../routes/budget-routes.js');
const { requirePermission } = await import('../middleware/permission-middleware.js');
const { errorHandler } = await import('../middleware/error-middleware.js');

function buildApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.adminId = req.header('x-admin-id') ?? 'admin-1';
    req.permissions = (req.header('x-permissions')?.split(',') ?? ['BUDGET']) as AppPermission[];
    next();
  });
  app.use('/api/budgets', requirePermission('BUDGET'), createBudgetRouter());
  app.use(errorHandler);
  return app;
}

const itemPayload = {
  value: -12.5,
  itemDate: '2026-10-20',
  description: 'Refund',
  additionalInfo: 'Adjustment',
  isPaid: false,
};

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe('budget routes', () => {
  it('requires the BUDGET permission', async () => {
    const response = await request(buildApp()).get('/api/budgets').set('x-permissions', 'INVESTMENTS');
    expect(response.status).toBe(403);
    expect(fakePrisma.budget.findMany).not.toHaveBeenCalled();
  });

  it('rejects non-UUID budget IDs with 400', async () => {
    const response = await request(buildApp()).get('/api/budgets/not-a-uuid');
    expect(response.status).toBe(400);
    expect(fakePrisma.budget.findFirst).not.toHaveBeenCalled();
  });

  it('lists budgets scoped to the authenticated owner', async () => {
    fakePrisma.budget.findMany.mockResolvedValueOnce([]);
    const response = await request(buildApp()).get('/api/budgets').set('x-admin-id', 'owner-2');
    expect(response.status).toBe(200);
    expect(fakePrisma.budget.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerId: 'owner-2' } }));
  });

  it('lists only users that have budgets for ADMIN users', async () => {
    fakePrisma.adminUser.findMany.mockResolvedValueOnce([{ id: 'owner-2', username: 'pedro', budgets: [{ id: BUDGET_ID }] }]);
    const response = await request(buildApp()).get('/api/budgets/users').set('x-permissions', 'BUDGET,ADMIN');
    expect(response.status).toBe(200);
    expect(fakePrisma.adminUser.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { budgets: { some: {} } } }));
    expect(response.body).toEqual([{ id: 'owner-2', username: 'pedro', budgets: [{ id: BUDGET_ID }] }]);
  });

  it('denies the user list to users without ADMIN permission', async () => {
    const response = await request(buildApp()).get('/api/budgets/users');
    expect(response.status).toBe(403);
    expect(fakePrisma.adminUser.findMany).not.toHaveBeenCalled();
  });

  it('creates a budget using the session owner and a trimmed name', async () => {
    fakePrisma.budget.create.mockResolvedValueOnce({ id: BUDGET_ID, name: 'Travel', ownerId: 'owner-2' });
    const response = await request(buildApp()).post('/api/budgets').set('x-admin-id', 'owner-2').send({ name: ' Travel ' });
    expect(response.status).toBe(201);
    expect(fakePrisma.budget.create).toHaveBeenCalledWith({ data: { name: 'Travel', ownerId: 'owner-2' } });
  });

  it('does not return a budget owned by someone else', async () => {
    fakePrisma.budget.findFirst.mockResolvedValueOnce(null);
    const response = await request(buildApp()).get(`/api/budgets/${PRIVATE_BUDGET_ID}`).set('x-admin-id', 'owner-2');
    expect(response.status).toBe(404);
    expect(fakePrisma.budget.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: PRIVATE_BUDGET_ID, ownerId: 'owner-2' } }));
  });

  it('allows ADMIN to view another owner budget', async () => {
    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: SHARED_BUDGET_ID, ownerId: 'owner-2', items: [] });
    const response = await request(buildApp()).get(`/api/budgets/${SHARED_BUDGET_ID}`).set('x-permissions', 'BUDGET,ADMIN');
    expect(response.status).toBe(200);
    expect(fakePrisma.budget.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: SHARED_BUDGET_ID } }));
  });

  it('creates signed item values under a budget owned by the session user', async () => {
    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: BUDGET_ID });
    fakePrisma.budgetItem.create.mockResolvedValueOnce({ id: ITEM_ID, budgetId: BUDGET_ID, ...itemPayload });
    const response = await request(buildApp()).post(`/api/budgets/${BUDGET_ID}/items`).set('x-admin-id', 'owner-2').send(itemPayload);
    expect(response.status).toBe(201);
    expect(fakePrisma.budget.findFirst).toHaveBeenCalledWith({ where: { id: BUDGET_ID, ownerId: 'owner-2' }, select: { id: true } });
    expect(fakePrisma.budgetItem.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ budgetId: BUDGET_ID, value: -12.5 }) }));
  });

  it('allows ADMIN to add, edit, and remove items in another user budget', async () => {
    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: SHARED_BUDGET_ID });
    fakePrisma.budgetItem.create.mockResolvedValueOnce({ id: ITEM_ID });
    fakePrisma.budgetItem.findFirst.mockResolvedValue({ id: EXISTING_ITEM_ID });
    fakePrisma.budgetItem.update.mockResolvedValueOnce({ id: EXISTING_ITEM_ID });

    const app = buildApp();
    const create = await request(app).post(`/api/budgets/${SHARED_BUDGET_ID}/items`).set('x-permissions', 'BUDGET,ADMIN').send(itemPayload);
    const update = await request(app).put(`/api/budgets/${SHARED_BUDGET_ID}/items/${EXISTING_ITEM_ID}`).set('x-permissions', 'BUDGET,ADMIN').send(itemPayload);
    const remove = await request(app).delete(`/api/budgets/${SHARED_BUDGET_ID}/items/${EXISTING_ITEM_ID}`).set('x-permissions', 'BUDGET,ADMIN');

    expect(create.status).toBe(201);
    expect(update.status).toBe(200);
    expect(remove.status).toBe(204);
    expect(fakePrisma.budget.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: SHARED_BUDGET_ID } }));
    expect(fakePrisma.budgetItem.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: EXISTING_ITEM_ID, budgetId: SHARED_BUDGET_ID } }));
  });

  it('defaults a new item to unpaid and rejects invalid precision and dates', async () => {
    fakePrisma.budget.findFirst.mockResolvedValue({ id: BUDGET_ID });
    fakePrisma.budgetItem.create.mockResolvedValue({ id: ITEM_ID });
    const app = buildApp();
    const defaultPaidResponse = await request(app).post(`/api/budgets/${BUDGET_ID}/items`).send({ value: 0, itemDate: '2026-10-20' });
    expect(defaultPaidResponse.status).toBe(201);
    expect(fakePrisma.budgetItem.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isPaid: false }) }));
    const invalidValue = await request(app).post(`/api/budgets/${BUDGET_ID}/items`).send({ value: 1.234, itemDate: '2026-10-20' });
    const invalidDate = await request(app).post(`/api/budgets/${BUDGET_ID}/items`).send({ value: 1, itemDate: '2026-02-30' });
    expect(invalidValue.status).toBe(400);
    expect(invalidDate.status).toBe(400);
  });

  it('does not update or delete an item unless its budget belongs to the session user', async () => {
    fakePrisma.budgetItem.findFirst.mockResolvedValue(null);
    const app = buildApp();
    const update = await request(app).put(`/api/budgets/${BUDGET_ID}/items/${ITEM_ID}`).send(itemPayload);
    const remove = await request(app).delete(`/api/budgets/${BUDGET_ID}/items/${ITEM_ID}`);
    expect(update.status).toBe(404);
    expect(remove.status).toBe(404);
    expect(fakePrisma.budgetItem.update).not.toHaveBeenCalled();
    expect(fakePrisma.budgetItem.delete).not.toHaveBeenCalled();
  });

  it('renames a budget for its owner or an ADMIN and rejects blank names or non-owners', async () => {
    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: BUDGET_ID });
    fakePrisma.budget.update.mockResolvedValueOnce({ id: BUDGET_ID, name: 'Renamed' });
    const app = buildApp();

    const renamed = await request(app)
      .put(`/api/budgets/${BUDGET_ID}`)
      .set('x-admin-id', 'owner-2')
      .send({ name: '  Renamed  ' });
    expect(renamed.status).toBe(200);
    expect(fakePrisma.budget.findFirst).toHaveBeenCalledWith({
      where: { id: BUDGET_ID, ownerId: 'owner-2' },
      select: { id: true },
    });
    expect(fakePrisma.budget.update).toHaveBeenCalledWith({
      where: { id: BUDGET_ID },
      data: { name: 'Renamed' },
    });

    const invalid = await request(app).put(`/api/budgets/${BUDGET_ID}`).send({ name: '   ' });
    expect(invalid.status).toBe(400);

    fakePrisma.budget.findFirst.mockResolvedValueOnce(null);
    const notFound = await request(app)
      .put(`/api/budgets/${PRIVATE_BUDGET_ID}`)
      .set('x-admin-id', 'owner-2')
      .send({ name: 'Nope' });
    expect(notFound.status).toBe(404);
  });

  it('deletes an empty budget and blocks deletion with 409 when items exist or arrive concurrently', async () => {
    const app = buildApp();

    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: BUDGET_ID, _count: { items: 2 } });
    const nonEmpty = await request(app).delete(`/api/budgets/${BUDGET_ID}`).set('x-admin-id', 'owner-2');
    expect(nonEmpty.status).toBe(409);
    expect(fakePrisma.budget.deleteMany).not.toHaveBeenCalled();

    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: BUDGET_ID, _count: { items: 0 } });
    fakePrisma.budget.deleteMany.mockResolvedValueOnce({ count: 0 });
    const raced = await request(app).delete(`/api/budgets/${BUDGET_ID}`).set('x-admin-id', 'owner-2');
    expect(raced.status).toBe(409);

    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: BUDGET_ID, _count: { items: 0 } });
    fakePrisma.budget.deleteMany.mockResolvedValueOnce({ count: 1 });
    const deleted = await request(app).delete(`/api/budgets/${BUDGET_ID}`).set('x-admin-id', 'owner-2');
    expect(deleted.status).toBe(204);
    expect(fakePrisma.budget.deleteMany).toHaveBeenCalledWith({
      where: { id: BUDGET_ID, ownerId: 'owner-2', items: { none: {} } },
    });

    fakePrisma.budget.findFirst.mockResolvedValueOnce(null);
    const forbidden = await request(app).delete(`/api/budgets/${OTHER_BUDGET_ID}`).set('x-admin-id', 'owner-2');
    expect(forbidden.status).toBe(404);

    fakePrisma.budget.findFirst.mockResolvedValueOnce({ id: OTHER_BUDGET_ID, _count: { items: 0 } });
    fakePrisma.budget.deleteMany.mockResolvedValueOnce({ count: 1 });
    const adminDeleted = await request(app)
      .delete(`/api/budgets/${OTHER_BUDGET_ID}`)
      .set('x-permissions', 'BUDGET,ADMIN');
    expect(adminDeleted.status).toBe(204);
    expect(fakePrisma.budget.deleteMany).toHaveBeenLastCalledWith({
      where: { id: OTHER_BUDGET_ID, items: { none: {} } },
    });
  });
});
