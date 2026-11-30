import { describe, expect, it, jest } from '@jest/globals';
import { DataSource } from 'typeorm';

import { AiRequestLog } from 'src/core/ai-database/entities/ai-request-log.entity';
import { UserRole } from 'src/core/enums/user-role.enum';
import { RequestUserContext } from 'src/core/security/request-user.context';
import { TenantContext } from 'src/core/tenant/tenant.context';
import { Audience } from 'src/modules/audiences/entities/audience.entity';
import { Customer } from 'src/modules/customer/customer/entities/customer.entity';
import { DocumentCustomer } from 'src/modules/documents/document-customer/entities/document-customer.entity';
import { Dossier } from 'src/modules/dossiers/entities/dossier.entity';
import { Facture } from 'src/modules/facture/entities/facture.entity';
import { User } from 'src/modules/iam/user/entities/user.entity';
import { ONBOARDING_CHECKLIST_STEPS } from '../entities/user-settings.entity';
import { OnboardingChecklistSubscriber } from '../subscribers/onboarding-checklist.subscriber';
import { OnboardingChecklistService } from './onboarding-checklist.service';
import { UserSettingsService } from './user-settings.service';

function makeService(rows: any[] = []) {
  const query = jest.fn<(...args: any[]) => Promise<any[]>>(async () => rows);
  const db = { query, subscribers: [] } as unknown as DataSource;
  const userSettings = {
    findByUser: jest.fn(async () => ({ user_id: 7 })),
  } as unknown as UserSettingsService;
  const tenantContext = new TenantContext();
  const service = new OnboardingChecklistService(db, userSettings, tenantContext);
  return { service, db, query, userSettings, tenantContext };
}

describe('OnboardingChecklistService', () => {
  it('renvoie 0/7 quand aucune étape personnelle n’est enregistrée (cabinet existant ou neuf)', async () => {
    const { service } = makeService([{ onboarding_tours: JSON.stringify({ seen: { welcome: '1@x' } }) }]);

    const result = await service.get(7, 3);

    expect(result.steps).toEqual(ONBOARDING_CHECKLIST_STEPS.map((id) => ({ id, done: false })));
  });

  it('coche uniquement les étapes présentes dans onboarding_tours.checklist (JSON chaîne ou objet)', async () => {
    const payload = {
      seen: {},
      checklist: { client: '2026-11-30T20:00:00.000Z', ai: '2026-11-30T20:05:00.000Z' },
    };
    for (const raw of [JSON.stringify(payload), payload]) {
      const { service } = makeService([{ onboarding_tours: raw }]);
      const result = await service.get(7, 3);
      expect(result.steps.filter((s) => s.done).map((s) => s.id)).toEqual(['client', 'ai']);
    }
  });

  it('ne réécrit pas en base si l’étape est déjà cochée', async () => {
    const { service, query, userSettings } = makeService([{ done: '"2026-11-30T20:00:00.000Z"' }]);

    await service.markStepDone(7, 3, 'client');

    expect(query).toHaveBeenCalledTimes(1);
    expect(userSettings.findByUser).not.toHaveBeenCalled();
  });

  it('fusionne $.checklist.<step> quand la ligne user_settings existe et que l’étape est absente', async () => {
    const { service, query, userSettings } = makeService([{ done: null }]);

    await service.markStepDone(7, 3, 'dossier');

    expect(userSettings.findByUser).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(2);
    expect(String(query.mock.calls[1][0])).toContain('JSON_MERGE_PATCH');
    expect(query.mock.calls[1][1]).toEqual([
      'dossier',
      expect.any(String),
      7,
      3,
      '$.checklist.dossier',
      '$.checklist.dossier',
    ]);
  });

  it('crée la ligne user_settings si elle n’existe pas encore avant de cocher l’étape', async () => {
    const { service, query, userSettings } = makeService([]);

    await service.markStepDone(7, 3, 'ai');

    expect(userSettings.findByUser).toHaveBeenCalledWith(7, 3);
    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe('OnboardingChecklistSubscriber', () => {
  const userContext = new RequestUserContext();

  function makeSubscriber() {
    const dataSource = { subscribers: [] as any[] } as unknown as DataSource;
    const checklist = {
      markStepDone: jest.fn(async () => undefined),
    } as unknown as OnboardingChecklistService;
    const subscriber = new OnboardingChecklistSubscriber(dataSource, checklist);
    return { subscriber, checklist, dataSource };
  }

  it('s’enregistre sur le DataSource et coche les 7 étapes pour l’utilisateur acteur', async () => {
    const { subscriber, checklist, dataSource } = makeSubscriber();
    expect(dataSource.subscribers).toContain(subscriber);

    const cases: Array<[unknown, Record<string, any>, string]> = [
      [Customer, { id: 1, tenant_id: 9 }, 'client'],
      [Dossier, { id: 2, tenant_id: 9 }, 'dossier'],
      [Audience, { id: 3, tenant_id: 9 }, 'audience'],
      [DocumentCustomer, { id: 4, tenant_id: 9 }, 'document'],
      [Facture, { id: 'f-1', tenant_id: 9 }, 'facture'],
      [User, { id: 99, tenant_id: 9, role: UserRole.AVOCAT }, 'team'],
    ];

    for (const [target, entity, step] of cases) {
      await userContext.run({ userId: 42, role: UserRole.ADMIN, permissions: [] }, () =>
        subscriber.afterInsert({ metadata: { target }, entity } as any),
      );
      expect(checklist.markStepDone).toHaveBeenLastCalledWith(42, 9, step);
    }

    // AiRequestLog : inséré dans AiQuotaGuard avant RequestUserInterceptor → user_id sur l’entité.
    await subscriber.afterInsert({
      metadata: { target: AiRequestLog },
      entity: { id: 10, tenant_id: 9, user_id: 42 },
    } as any);
    expect(checklist.markStepDone).toHaveBeenLastCalledWith(42, 9, 'ai');
  });

  it('ignore les comptes portail client, l’auto-création, les scripts sans acteur et l’impersonation', async () => {
    const { subscriber, checklist } = makeSubscriber();

    // Compte portail client
    await userContext.run({ userId: 42, role: UserRole.ADMIN, permissions: [] }, () =>
      subscriber.afterInsert({
        metadata: { target: User },
        entity: { id: 88, tenant_id: 9, role: UserRole.CLIENT, customer: { id: 5 } },
      } as any),
    );
    // Auto-création (id === actor)
    await userContext.run({ userId: 42, role: UserRole.ADMIN, permissions: [] }, () =>
      subscriber.afterInsert({
        metadata: { target: User },
        entity: { id: 42, tenant_id: 9, role: UserRole.ADMIN },
      } as any),
    );
    // Script / seeder hors requête utilisateur
    await subscriber.afterInsert({
      metadata: { target: Customer },
      entity: { id: 1, tenant_id: 9 },
    } as any);
    // Session support (« en tant que »)
    await userContext.run({ userId: 42, role: UserRole.ADMIN, permissions: [], impersonating: true }, () =>
      subscriber.afterInsert({
        metadata: { target: Customer },
        entity: { id: 2, tenant_id: 9 },
      } as any),
    );
    // Client du portail qui dépose un document
    await userContext.run({ userId: 50, role: UserRole.CLIENT, permissions: [] }, () =>
      subscriber.afterInsert({
        metadata: { target: DocumentCustomer },
        entity: { id: 3, tenant_id: 9, uploaded_by_id: 50 },
      } as any),
    );

    expect(checklist.markStepDone).not.toHaveBeenCalled();
  });

  it('n’interrompt jamais une création si la mise à jour de la checklist échoue', async () => {
    const { subscriber, checklist } = makeSubscriber();
    (checklist.markStepDone as jest.Mock<any>).mockRejectedValue(new Error('DB indisponible'));

    await expect(
      userContext.run({ userId: 42, role: UserRole.ADMIN, permissions: [] }, () =>
        subscriber.afterInsert({
          metadata: { target: Customer },
          entity: { id: 1, tenant_id: 9 },
        } as any),
      ),
    ).resolves.toBeUndefined();
  });
});
