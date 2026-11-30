/**
 * Seeding différé : les référentiels du cabinet sont copiés quand il devient
 * utilisable (paiement confirmé), jamais pour un cabinet suspendu manuellement.
 */
import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { SubscriptionsService } from './subscriptions.service';

function fakeRepo<T extends { id: number }>(rows: T[]) {
  const matches = (row: any, where: any) =>
    Object.entries(where ?? {}).every(([k, v]) => row[k] === v);
  return {
    rows,
    findOne: jest.fn(async (opts: any) => {
      const found = rows.filter((r) => matches(r, opts?.where));
      return found[0] ?? null;
    }),
    save: jest.fn(async (entity: any) => {
      const i = rows.findIndex((r) => r.id === entity.id);
      if (i >= 0) Object.assign(rows[i], entity);
      return entity;
    }),
    update: jest.fn(async () => ({ affected: 0 })),
  };
}

function build(cabinetOverrides: Record<string, any> = {}, provisioned = true) {
  const cabinet: any = {
    id: 5,
    status: 'suspended',
    suspension_reason: 'payment_required',
    suspended_at: new Date(),
    suspended_by_admin_id: null,
    suspension_note: null,
    plan_id: 2,
    trial_ends_at: null,
    ...cabinetOverrides,
  };
  const sub: any = {
    id: 50,
    cabinet_id: 5,
    plan_id: 2,
    status: 'pending_payment',
    is_trial: false,
    trial_ends_at: null,
    ends_at: new Date(Date.now() + 30 * 86400000),
    created_at: new Date(),
    billing_cycle: 'monthly',
    amount: 9900,
    currency: 'XAF',
  };
  const payment: any = {
    id: 500,
    subscription_id: 50,
    cabinet_id: 5,
    status: 'pending',
    amount: 9900,
    currency: 'XAF',
    method: null,
  };
  const appEvents: any = { emit: jest.fn() };
  const references: any = {
    provisionDeferredCabinet: jest.fn(async () => provisioned),
  };
  const service = new SubscriptionsService(
    fakeRepo([sub]) as any,
    fakeRepo([payment]) as any,
    fakeRepo([cabinet]) as any,
    fakeRepo([]) as any,
    { providerName: 'test', isTest: true } as any,
    {} as any,
    { assignNumber: jest.fn(async () => 'REC-1') } as any,
    {} as any,
    { record: jest.fn(async () => undefined) } as any,
    {} as any,
    {} as any,
    appEvents,
    references,
  );
  return { service, payment, cabinet, appEvents, references };
}

describe('SubscriptionsService — seeding différé à l’activation', () => {
  let ctx: ReturnType<typeof build>;

  beforeEach(() => {
    ctx = build();
  });

  it('copie les référentiels une fois le paiement confirmé et signale l’activation', async () => {
    await ctx.service.confirmPayment(ctx.payment);

    expect(ctx.cabinet.status).toBe('active');
    expect(ctx.references.provisionDeferredCabinet).toHaveBeenCalledTimes(1);
    expect(ctx.references.provisionDeferredCabinet).toHaveBeenCalledWith(5);
    expect(ctx.appEvents.emit).toHaveBeenCalledWith('cabinet.provisioned', {
      cabinetId: 5,
    });
  });

  it('n’émet pas d’événement quand le cabinet était déjà initialisé', async () => {
    ctx = build({}, false);
    await ctx.service.confirmPayment(ctx.payment);

    expect(ctx.references.provisionDeferredCabinet).toHaveBeenCalledTimes(1);
    expect(ctx.appEvents.emit).not.toHaveBeenCalledWith(
      'cabinet.provisioned',
      expect.anything(),
    );
  });

  it('ne copie rien pour un cabinet suspendu manuellement', async () => {
    ctx = build({ suspension_reason: 'manual' });
    await ctx.service.confirmPayment(ctx.payment);

    expect(ctx.cabinet.status).toBe('suspended');
    expect(ctx.references.provisionDeferredCabinet).not.toHaveBeenCalled();
  });
});
