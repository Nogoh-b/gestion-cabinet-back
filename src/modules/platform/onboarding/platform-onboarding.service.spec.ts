import { describe, expect, it, jest } from '@jest/globals';
import { DataSource } from 'typeorm';

import { PlatformOnboardingService } from './platform-onboarding.service';

describe('PlatformOnboardingService', () => {
  it('agrège checklist_done par cabinet à partir de user_settings.onboarding_tours.checklist', async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM cabinets')) {
        return [
          { id: 1, name: 'Cabinet Martin', status: 'ACTIVE' },
          { id: 2, name: 'OOk', status: 'ACTIVE' },
        ];
      }
      if (sql.includes('welcome_seen')) {
        return [
          { tenant_id: 1, staff: 3, welcome_seen: 2 },
          { tenant_id: 2, staff: 1, welcome_seen: 1 },
        ];
      }
      if (sql.includes('$.checklist')) {
        return [
          {
            tenant_id: 1,
            onboarding_tours: JSON.stringify({
              seen: {},
              checklist: { client: '2026-11-30T10:00:00.000Z' },
            }),
          },
          {
            tenant_id: 1,
            onboarding_tours: {
              seen: {},
              checklist: { dossier: '2026-11-30T11:00:00.000Z', ai: '2026-11-30T11:05:00.000Z' },
            },
          },
        ];
      }
      return [];
    });

    const service = new PlatformOnboardingService({ query } as unknown as DataSource);
    const overview = await service.overview('90');

    expect(overview.cabinets).toEqual([
      expect.objectContaining({
        id: 1,
        name: 'Cabinet Martin',
        checklist_done: ['client', 'dossier', 'ai'],
      }),
      expect.objectContaining({
        id: 2,
        name: 'OOk',
        checklist_done: [],
      }),
    ]);
  });
});
