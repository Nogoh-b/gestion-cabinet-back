import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  EntitySubscriberInterface,
  InsertEvent,
} from 'typeorm';
import { AiRequestLog } from 'src/core/ai-database/entities/ai-request-log.entity';
import { UserRole } from 'src/core/enums/user-role.enum';
import { getCurrentRequestUser } from 'src/core/security/request-user.context';
import {
  getCurrentTenantId,
  hasActiveTenant,
} from 'src/core/tenant/tenant.context';
import { Audience } from 'src/modules/audiences/entities/audience.entity';
import { Customer } from 'src/modules/customer/customer/entities/customer.entity';
import { DocumentCustomer } from 'src/modules/documents/document-customer/entities/document-customer.entity';
import { Dossier } from 'src/modules/dossiers/entities/dossier.entity';
import { Facture } from 'src/modules/facture/entities/facture.entity';
import { User } from 'src/modules/iam/user/entities/user.entity';
import { OnboardingChecklistStepId } from '../entities/user-settings.entity';
import { OnboardingChecklistService } from '../services/onboarding-checklist.service';

const ENTITY_TO_STEP = new Map<unknown, OnboardingChecklistStepId>([
  [Customer, 'client'],
  [Dossier, 'dossier'],
  [Audience, 'audience'],
  [DocumentCustomer, 'document'],
  [Facture, 'facture'],
  [AiRequestLog, 'ai'],
  [User, 'team'],
]);

/**
 * Écoute les créations des 7 entités suivies par « Premiers pas » et coche
 * l'étape correspondante pour l'utilisateur connecté qui réalise l'action.
 *
 * Ne lève jamais d'erreur afin de ne jamais perturber une transaction métier.
 */
@Injectable()
export class OnboardingChecklistSubscriber implements EntitySubscriberInterface {
  private readonly logger = new Logger(OnboardingChecklistSubscriber.name);

  constructor(
    @InjectDataSource() dataSource: DataSource,
    private readonly checklist: OnboardingChecklistService,
  ) {
    if (!dataSource.subscribers.includes(this)) {
      dataSource.subscribers.push(this);
    }
  }

  async afterInsert(event: InsertEvent<any>): Promise<void> {
    const step = ENTITY_TO_STEP.get(event.metadata?.target);
    if (!step || !event.entity) return;

    const reqUser = getCurrentRequestUser();
    if (reqUser?.impersonating) return;
    if (reqUser?.role === UserRole.CLIENT) return;

    const actorId = this.resolveActorId(step, event.entity, reqUser?.userId);
    if (!actorId) return;

    const tenantId =
      Number(event.entity.tenant_id) ||
      (hasActiveTenant() ? getCurrentTenantId() : 0);
    if (!Number.isInteger(tenantId) || tenantId <= 0) return;

    try {
      await this.checklist.markStepDone(actorId, tenantId, step);
    } catch (error) {
      this.logger.warn(
        `Échec marquage étape « ${step} » (user=${actorId}, tenant=${tenantId}) : ${(error as Error).message}`,
      );
    }
  }

  private resolveActorId(
    step: OnboardingChecklistStepId,
    entity: any,
    requestUserId?: number,
  ): number | null {
    const asId = (value: unknown): number | null => {
      const n = Number(value);
      return Number.isInteger(n) && n > 0 ? n : null;
    };

    if (step === 'ai') {
      // AiQuotaGuard insère AiRequestLog avant RequestUserInterceptor :
      // entity.user_id porte alors l'utilisateur authentifié.
      return asId(requestUserId) ?? asId(entity.user_id);
    }

    if (step === 'team') {
      // Un compte portail client n'est pas un collègue du cabinet.
      if (
        entity.role === UserRole.CLIENT ||
        entity.customer ||
        entity.customer_id
      ) {
        return null;
      }
      const actor = asId(requestUserId);
      const createdId = asId(entity.id);
      // Auto-inscription / création initiale sans utilisateur connecté : ignoré.
      if (!actor || (createdId && createdId === actor)) return null;
      return actor;
    }

    if (step === 'dossier') {
      return asId(requestUserId) ?? asId(entity.created_by_id);
    }

    if (step === 'document') {
      return asId(requestUserId) ?? asId(entity.uploaded_by_id);
    }

    return asId(requestUserId);
  }
}
