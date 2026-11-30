import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  TenantContext,
  getCurrentTenantId,
  hasActiveTenant,
} from 'src/core/tenant/tenant.context';
import {
  ONBOARDING_CHECKLIST_STEPS,
  OnboardingChecklistStepId,
} from '../entities/user-settings.entity';
import { UserSettingsService } from './user-settings.service';

export { ONBOARDING_CHECKLIST_STEPS, OnboardingChecklistStepId };

export interface OnboardingChecklistDto {
  steps: { id: OnboardingChecklistStepId; done: boolean }[];
}

function parseJson(value: unknown): any {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

function isRecordedStamp(value: unknown): boolean {
  if (value == null) return false;
  const text = String(value).trim();
  return text.length > 0 && text !== 'null' && text !== '""' && text !== 'false';
}

/**
 * Liste « Premiers pas » propre à chaque utilisateur : chaque étape est cochée
 * uniquement lorsque l'utilisateur connecté réalise l'action lui-même depuis la
 * mise en place de la fonctionnalité (ou sa dernière remise à zéro).
 */
@Injectable()
export class OnboardingChecklistService {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly userSettings: UserSettingsService,
    private readonly tenantContext: TenantContext,
  ) {}

  async get(userId: number, tenantId?: number): Promise<OnboardingChecklistDto> {
    const done = await this.readDoneSteps(userId, tenantId);
    return {
      steps: ONBOARDING_CHECKLIST_STEPS.map((id) => ({
        id,
        done: done.has(id),
      })),
    };
  }

  /**
   * Enregistre qu'un utilisateur a accompli une étape des « Premiers pas ».
   * Sans effet si l'étape est déjà cochée ; fusionne uniquement `$.checklist.<step>`
   * afin de ne jamais écraser les visites vues (`seen`, `skipped`, `profile`).
   */
  async markStepDone(
    userId: number,
    tenantId: number,
    step: OnboardingChecklistStepId,
  ): Promise<void> {
    if (
      !Number.isInteger(userId) ||
      userId <= 0 ||
      !Number.isInteger(tenantId) ||
      tenantId <= 0 ||
      !(ONBOARDING_CHECKLIST_STEPS as readonly string[]).includes(step)
    ) {
      return;
    }

    const path = `$.checklist.${step}`;
    const rows: Array<{ done: unknown }> = await this.db.query(
      'SELECT JSON_EXTRACT(onboarding_tours, ?) AS done FROM user_settings WHERE user_id = ? AND tenant_id = ? LIMIT 1',
      [path, userId, tenantId],
    );

    if (rows.length > 0 && isRecordedStamp(rows[0].done)) {
      return;
    }

    if (rows.length === 0) {
      // Rare : action réalisée avant la première lecture des préférences.
      await this.tenantContext.run(tenantId, () =>
        this.userSettings.findByUser(userId, tenantId),
      );
    }

    await this.db.query(
      `UPDATE user_settings
          SET onboarding_tours = JSON_MERGE_PATCH(
                CASE
                  WHEN onboarding_tours IS NOT NULL AND JSON_TYPE(onboarding_tours) = 'OBJECT'
                    THEN onboarding_tours
                  ELSE JSON_OBJECT('seen', JSON_OBJECT(), 'disabled', false)
                END,
                JSON_OBJECT('checklist', JSON_OBJECT(?, ?))
              )
        WHERE user_id = ? AND tenant_id = ?
          AND (JSON_EXTRACT(onboarding_tours, ?) IS NULL OR JSON_TYPE(JSON_EXTRACT(onboarding_tours, ?)) = 'NULL')`,
      [step, new Date().toISOString(), userId, tenantId, path, path],
    );
  }

  private async readDoneSteps(
    userId: number,
    tenantId?: number,
  ): Promise<Set<OnboardingChecklistStepId>> {
    const done = new Set<OnboardingChecklistStepId>();
    if (!Number.isInteger(userId) || userId <= 0) return done;

    const resolvedTenantId =
      tenantId && Number.isInteger(tenantId) && tenantId > 0
        ? tenantId
        : hasActiveTenant()
          ? getCurrentTenantId()
          : undefined;

    const rows: Array<{ onboarding_tours: unknown }> = resolvedTenantId
      ? await this.db.query(
          'SELECT onboarding_tours FROM user_settings WHERE user_id = ? AND tenant_id = ? LIMIT 1',
          [userId, resolvedTenantId],
        )
      : await this.db.query(
          'SELECT onboarding_tours FROM user_settings WHERE user_id = ? LIMIT 1',
          [userId],
        );

    const checklist = parseJson(rows[0]?.onboarding_tours)?.checklist;
    if (!checklist || typeof checklist !== 'object') return done;

    for (const step of ONBOARDING_CHECKLIST_STEPS) {
      if (typeof checklist[step] === 'string' && checklist[step]) {
        done.add(step);
      }
    }
    return done;
  }
}
