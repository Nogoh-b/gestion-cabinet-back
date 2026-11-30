import { ReferenceAdapter } from './reference-adapter';
import { ReferenceItem } from './reference-data.types';
import { RolePermission } from '../iam/role-permission/entities/role-permission.entity';
import {
  ReferenceProvenance,
  ReferenceTenantBinding,
} from './entities/reference-data.entity';
import { Cabinet } from '../cabinet/entities/cabinet.entity';

class FakePermission {}
class FakeRole {}

const item = (
  kind: string,
  key: string,
  values: Record<string, any>,
): ReferenceItem => ({ kind, key, active: true, values, links: {} });

describe('ReferenceAdapter.apply — écritures groupées', () => {
  const registry: any = {
    metadata: (kind: string) => ({
      target: kind === 'permissions' ? FakePermission : FakeRole,
      columns: [
        { propertyName: 'code' },
        { propertyName: 'name' },
        { propertyName: 'status' },
      ],
    }),
    relationFields: () => ({}),
    columns: () => [],
  };
  const adapter = new ReferenceAdapter(registry, {} as any);

  function build() {
    let seq = 0;
    const saves: Array<{ target: any; count: number }> = [];
    const inserts: Array<{ entity: any; rows: any[] }> = [];
    const cabinetUpdates: any[] = [];
    const bindings: any[] = [];
    const withId = (e: any) => Object.assign(e, { id: ++seq });
    const em: any = {
      create: (_entity: any, value: any) => ({ ...value }),
      getRepository: (target: any) => ({
        create: (value: any) => ({ ...value }),
        save: async (entities: any) => {
          saves.push({
            target,
            count: Array.isArray(entities) ? entities.length : 1,
          });
          return Array.isArray(entities) ? entities.map(withId) : withId(entities);
        },
        update: async (_id: any, patch: any) => {
          if (target === Cabinet) cabinetUpdates.push(patch);
          return { affected: 1 };
        },
      }),
      createQueryBuilder: () => ({
        insert: () => ({
          into: (entity: any) => ({
            values: (rows: any[]) => ({
              execute: async () => {
                inserts.push({ entity, rows });
              },
            }),
          }),
        }),
      }),
      save: async (entity: any, value: any) => {
        if (entity === ReferenceTenantBinding) bindings.push(value);
        return value;
      },
    };
    return { em, saves, inserts, cabinetUpdates, bindings };
  }

  it('insère permissions, liens rôle↔droit et provenances en lots', async () => {
    const items: ReferenceItem[] = [
      item('permissions', 'a', { code: 'a' }),
      item('permissions', 'b', { code: 'b' }),
      item('permissions', 'c', { code: 'c' }),
      item('roles', 'admin', {
        code: 'admin',
        name: 'Admin',
        permissions: ['a', 'b', 'c'],
      }),
      item('currencies', 'XAF', { code: 'XAF', label: 'Franc CFA' }),
      item('settings', 'currency', { currency: 'XAF' }),
      item('settings', 'currency_symbol', { currency_symbol: 'FCFA' }),
    ];
    const snapshot: any = {
      rows: new Map(),
      provenance: new Map(),
      local: new Map(),
      normalized: new Map(),
      cabinet: { id: 7 },
      binding: null,
    };
    const changes = adapter.changes(items, snapshot);
    const ctx = build();

    const result = await adapter.apply(
      7,
      'rev-1',
      items,
      changes,
      [],
      ctx.em,
      { snapshot, live: changes, profileId: 'profile-1' },
    );

    // 3 permissions enregistrées en UNE sauvegarde groupée.
    const permissionSaves = ctx.saves.filter((s) => s.target === FakePermission);
    expect(permissionSaves).toEqual([{ target: FakePermission, count: 3 }]);

    // 3 liens rôle↔droit en UN seul INSERT (et non 3 × SELECT + INSERT).
    const roleLinks = ctx.inserts.filter((i) => i.entity === RolePermission);
    expect(roleLinks).toHaveLength(1);
    expect(roleLinks[0].rows).toHaveLength(3);
    expect(roleLinks[0].rows[0]).toMatchObject({ tenant_id: 7, status: 1 });

    // Une provenance par élément, insérée en lot.
    const provenance = ctx.inserts.filter((i) => i.entity === ReferenceProvenance);
    expect(provenance).toHaveLength(1);
    expect(provenance[0].rows).toHaveLength(items.length);

    // Les réglages sont fusionnés en un seul UPDATE du cabinet.
    expect(ctx.cabinetUpdates).toEqual([
      { currency: 'XAF', currency_symbol: 'FCFA' },
    ]);

    expect(ctx.bindings).toEqual([
      expect.objectContaining({
        cabinet_id: 7,
        profile_id: 'profile-1',
        revision_id: 'rev-1',
      }),
    ]);
    expect(result).toEqual({
      created: items.length,
      updated: 0,
      preserved: 0,
      unchanged: 0,
    });
  });

  it('refuse un aperçu périmé', async () => {
    const items = [item('permissions', 'a', { code: 'a' })];
    const snapshot: any = {
      rows: new Map(),
      provenance: new Map(),
      local: new Map(),
      normalized: new Map(),
      cabinet: { id: 7 },
      binding: null,
    };
    const changes = adapter.changes(items, snapshot);
    const stale = changes.map((c) => ({ ...c, fingerprint: 'obsolete' }));
    await expect(
      adapter.apply(7, 'rev-1', items, stale, [], build().em, {
        snapshot,
        live: changes,
        profileId: 'profile-1',
      }),
    ).rejects.toThrow(/Aperçu périmé/);
  });
});
