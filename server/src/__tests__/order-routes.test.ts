import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { ConflictError, NotFoundError, UnprocessableEntityError } from '../lib/errors.js';

const INV_1 = '00000000-0000-4000-8000-000000000001';
const ORD_1 = '00000000-0000-4000-8000-000000000011';

const fakeService = {
  createOrder: vi.fn(),
  listAllOrders: vi.fn(),
  listOrders: vi.fn(),
  updateOrder: vi.fn(),
  deleteOrder: vi.fn(),
};

vi.mock('../services/order-service.js', () => ({
  createOrderService: vi.fn(() => fakeService),
}));

vi.mock('../lib/prisma-client.js', () => ({ prisma: {} }));

const { createInvestmentOrderRouter, createOrdersRouter } = await import('../routes/order-routes.js');
const { errorHandler } = await import('../middleware/error-middleware.js');

function buildApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use('/api/investments', createInvestmentOrderRouter());
  app.use('/api/orders', createOrdersRouter());
  app.use(errorHandler);
  return app;
}

const validOrderPayload = {
  type: 'BUY',
  quantity: 10,
  price: 25.5,
  orderDate: '2026-04-10',
};

const samplePosition = { quantity: '10.00000000', averagePrice: '25.50000000' };

beforeEach(() => vi.clearAllMocks());

describe('order routes', () => {
  it('lists all orders and investment-specific orders', async () => {
    fakeService.listAllOrders.mockResolvedValueOnce([{ id: ORD_1 }]);
    fakeService.listOrders.mockResolvedValueOnce([{ id: ORD_1 }]);
    const app = buildApp();

    const allRes = await request(app).get('/api/orders');
    const byInvRes = await request(app).get(`/api/investments/${INV_1}/orders`);

    expect(allRes.status).toBe(200);
    expect(allRes.body).toEqual([{ id: ORD_1 }]);
    expect(byInvRes.status).toBe(200);
    expect(byInvRes.body).toEqual([{ id: ORD_1 }]);
    expect(fakeService.listOrders).toHaveBeenCalledWith(INV_1);
  });

  it('rejects non-UUID path params with 400', async () => {
    const res = await request(buildApp()).get('/api/investments/not-a-uuid/orders');
    expect(res.status).toBe(400);
    expect(fakeService.listOrders).not.toHaveBeenCalled();
  });

  describe('POST /api/investments/:id/orders', () => {
    it('creates an order and returns 201 with the computed position', async () => {
      fakeService.createOrder.mockResolvedValueOnce(samplePosition);

      const res = await request(buildApp())
        .post(`/api/investments/${INV_1}/orders`)
        .send(validOrderPayload);

      expect(res.status).toBe(201);
      expect(res.body).toEqual(samplePosition);
      expect(fakeService.createOrder).toHaveBeenCalledWith(INV_1, expect.objectContaining({
        type: 'BUY',
        quantity: 10,
        price: 25.5,
      }));
    });

    it('returns 400 on invalid order payload without calling service', async () => {
      const res = await request(buildApp())
        .post(`/api/investments/${INV_1}/orders`)
        .send({ type: 'BUY', quantity: -5, price: 10, orderDate: '2026-04-10' });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Validation failed');
      expect(fakeService.createOrder).not.toHaveBeenCalled();
    });

    it('maps service domain errors to 404, 409, and 422', async () => {
      const app = buildApp();

      fakeService.createOrder.mockRejectedValueOnce(new NotFoundError(`Investment with id "${INV_1}" not found`));
      const notFound = await request(app).post(`/api/investments/${INV_1}/orders`).send(validOrderPayload);
      expect(notFound.status).toBe(404);

      fakeService.createOrder.mockRejectedValueOnce(new ConflictError('Investment "ITUB3" is already archived'));
      const archived = await request(app).post(`/api/investments/${INV_1}/orders`).send(validOrderPayload);
      expect(archived.status).toBe(409);

      fakeService.createOrder.mockRejectedValueOnce(new UnprocessableEntityError('Sell quantity exceeds available position'));
      const oversell = await request(app).post(`/api/investments/${INV_1}/orders`).send(validOrderPayload);
      expect(oversell.status).toBe(422);
    });
  });

  describe('PUT /api/investments/:id/orders/:orderId', () => {
    it('updates an order and returns 200', async () => {
      fakeService.updateOrder.mockResolvedValueOnce(samplePosition);

      const res = await request(buildApp())
        .put(`/api/investments/${INV_1}/orders/${ORD_1}`)
        .send({ quantity: 20 });

      expect(res.status).toBe(200);
      expect(res.body).toEqual(samplePosition);
      expect(fakeService.updateOrder).toHaveBeenCalledWith(INV_1, ORD_1, { quantity: 20 });
    });

    it('returns 400 on invalid update payload', async () => {
      const res = await request(buildApp())
        .put(`/api/investments/${INV_1}/orders/${ORD_1}`)
        .send({ quantity: 0 });

      expect(res.status).toBe(400);
      expect(fakeService.updateOrder).not.toHaveBeenCalled();
    });

    it('maps update errors to 404, 409, and 422', async () => {
      const app = buildApp();

      fakeService.updateOrder.mockRejectedValueOnce(new NotFoundError(`Order "${ORD_1}" not found`));
      expect((await request(app).put(`/api/investments/${INV_1}/orders/${ORD_1}`).send({ quantity: 5 })).status).toBe(404);

      fakeService.updateOrder.mockRejectedValueOnce(new ConflictError('Investment is already archived'));
      expect((await request(app).put(`/api/investments/${INV_1}/orders/${ORD_1}`).send({ quantity: 5 })).status).toBe(409);

      fakeService.updateOrder.mockRejectedValueOnce(new UnprocessableEntityError('Order update would leave a negative position'));
      expect((await request(app).put(`/api/investments/${INV_1}/orders/${ORD_1}`).send({ quantity: 5 })).status).toBe(422);
    });
  });

  describe('DELETE /api/investments/:id/orders/:orderId', () => {
    it('deletes an order and returns the recomputed position', async () => {
      fakeService.deleteOrder.mockResolvedValueOnce(samplePosition);

      const res = await request(buildApp()).delete(`/api/investments/${INV_1}/orders/${ORD_1}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual(samplePosition);
      expect(fakeService.deleteOrder).toHaveBeenCalledWith(INV_1, ORD_1);
    });

    it('maps delete errors to 404, 409, and 422', async () => {
      const app = buildApp();

      fakeService.deleteOrder.mockRejectedValueOnce(new NotFoundError('Order not found'));
      expect((await request(app).delete(`/api/investments/${INV_1}/orders/${ORD_1}`)).status).toBe(404);

      fakeService.deleteOrder.mockRejectedValueOnce(new ConflictError('Investment is already archived'));
      expect((await request(app).delete(`/api/investments/${INV_1}/orders/${ORD_1}`)).status).toBe(409);

      fakeService.deleteOrder.mockRejectedValueOnce(new UnprocessableEntityError('Cannot delete this order because a later SELL would go negative'));
      expect((await request(app).delete(`/api/investments/${INV_1}/orders/${ORD_1}`)).status).toBe(422);
    });
  });
});
