import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  ONBOARDING_CHECKLIST_STEPS,
  OnboardingChecklistStepId,
} from 'src/modules/settings/entities/user-settings.entity';

const num = (value: unknown) => Number(value ?? 0) || 0;

function parseJson(value: unknown): any {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return null;
  }
}

/**
 * Prise en main vue de la plateforme : réussite de chaque visite guidée, étape
 * où l'on abandonne, et avancement des cabinets (accueil vu, Premiers pas
 * réellement accomplis par les membres du cabinet depuis l'activation).
 */
@Injectable()
export class PlatformOnboardingService {
  constructor(@InjectDataSource() private readonly db: DataSource) {}

  async overview(daysRaw?: string) {
    const days = Math.min(Math.max(Number(daysRaw) || 90, 1), 730);
    const since = `created_at >= DATE_SUB(NOW(), INTERVAL ${days} DAY)`;

    const [tours, abandons, cabinets, members, events, checklistRows] = await Promise.all([
      this.db.query(
        `SELECT tour_id, COUNT(*) plays, SUM(outcome = 'completed') completed, SUM(outcome = 'abandoned') abandoned,
                SUM(\`trigger\` = 'replay') replays, COUNT(DISTINCT tenant_id, user_id) users
           FROM onboarding_tour_events WHERE ${since} GROUP BY tour_id ORDER BY plays DESC`,
      ),
      this.db.query(
        `SELECT tour_id, step_reached, COUNT(*) count
           FROM onboarding_tour_events WHERE ${since} AND outcome = 'abandoned'
          GROUP BY tour_id, step_reached`,
      ),
      this.db.query('SELECT id, name, status FROM cabinets ORDER BY name'),
      this.db.query(
        `SELECT u.tenant_id, COUNT(*) staff,
                SUM(JSON_EXTRACT(s.onboarding_tours, '$.seen.welcome') IS NOT NULL) welcome_seen
           FROM \`user\` u LEFT JOIN user_settings s ON s.user_id = u.id
          WHERE u.deleted_at IS NULL AND u.customer_id IS NULL
          GROUP BY u.tenant_id`,
      ),
      this.db.query(
        `SELECT tenant_id, SUM(outcome = 'completed') completed, SUM(outcome = 'abandoned') abandoned, MAX(created_at) last_at
           FROM onboarding_tour_events WHERE ${since} GROUP BY tenant_id`,
      ),
      this.db.query(
        `SELECT u.tenant_id, s.onboarding_tours
           FROM \`user\` u
           JOIN user_settings s ON s.user_id = u.id
          WHERE u.deleted_at IS NULL AND u.customer_id IS NULL
            AND JSON_EXTRACT(s.onboarding_tours, '$.checklist') IS NOT NULL`,
      ),
    ]);

    const stepsByTour = new Map<string, { step: number; count: number }[]>();
    for (const row of abandons) {
      const list = stepsByTour.get(row.tour_id) ?? [];
      list.push({ step: num(row.step_reached), count: num(row.count) });
      stepsByTour.set(row.tour_id, list);
    }

    const memberStats = new Map<number, any>(members.map((row: any) => [num(row.tenant_id), row]));
    const eventStats = new Map<number, any>(events.map((row: any) => [num(row.tenant_id), row]));
    const checklistByTenant = new Map<number, Set<OnboardingChecklistStepId>>();
    for (const row of checklistRows as Array<{ tenant_id: unknown; onboarding_tours: unknown }>) {
      const tenantId = num(row.tenant_id);
      const checklist = parseJson(row.onboarding_tours)?.checklist;
      if (!tenantId || !checklist || typeof checklist !== 'object') continue;
      let done = checklistByTenant.get(tenantId);
      if (!done) {
        done = new Set();
        checklistByTenant.set(tenantId, done);
      }
      for (const step of ONBOARDING_CHECKLIST_STEPS) {
        if (typeof checklist[step] === 'string' && checklist[step]) {
          done.add(step);
        }
      }
    }

    return {
      days,
      checklist_steps: [...ONBOARDING_CHECKLIST_STEPS],
      tours: tours.map((row: any) => {
        const plays = num(row.plays);
        return {
          tour_id: row.tour_id,
          plays,
          users: num(row.users),
          completed: num(row.completed),
          abandoned: num(row.abandoned),
          replays: num(row.replays),
          completion_rate: plays ? Math.round((num(row.completed) / plays) * 100) : 0,
          abandon_steps: (stepsByTour.get(row.tour_id) ?? []).sort((a, b) => a.step - b.step),
        };
      }),
      cabinets: cabinets.map((row: any) => {
        const id = num(row.id);
        const memberRow = memberStats.get(id);
        const eventRow = eventStats.get(id);
        const last = eventRow?.last_at ? new Date(eventRow.last_at) : null;
        const done = checklistByTenant.get(id);
        return {
          id,
          name: row.name,
          status: row.status ?? null,
          staff: num(memberRow?.staff),
          welcome_seen: num(memberRow?.welcome_seen),
          completed: num(eventRow?.completed),
          abandoned: num(eventRow?.abandoned),
          last_activity_at: last && !Number.isNaN(last.getTime()) ? last.toISOString() : null,
          checklist_done: ONBOARDING_CHECKLIST_STEPS.filter((step) => done?.has(step)),
        };
      }),
    };
  }
}
