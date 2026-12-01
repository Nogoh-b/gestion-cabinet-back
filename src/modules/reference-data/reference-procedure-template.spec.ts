import { describe, expect, it } from '@jest/globals';
import {
  ProcedureTemplate,
  ProcedureTemplateLifecycle,
} from '../procedure/entities/procedure-template.entity';
import { Stage } from '../procedure/entities/stage.entity';
import { Transition } from '../procedure/entities/transition.entity';
import { Cycle } from '../procedure/entities/cycle.entity';
import {
  buildProcedureTemplateSnapshot,
  hashProcedureTemplateSnapshot,
} from '../procedure/utils/procedure-template-versioning.util';
import { ReferenceAdapter } from './reference-adapter';
import { ReferenceItem } from './reference-data.types';
import { ReferenceRegistry } from './reference-registry';
import {
  ReferenceProvenance,
  ReferenceRevision,
  ReferenceTenantBinding,
} from './entities/reference-data.entity';
import { RolePermission } from '../iam/role-permission/entities/role-permission.entity';
import { Cabinet } from '../cabinet/entities/cabinet.entity';

function buildMemoryDb() {
  const metas = new Map<any, any>([
    [
      ProcedureTemplate,
      {
        target: ProcedureTemplate,
        tableName: 'procedure_templates',
        columns: [
          { propertyName: 'id', type: 'uuid', isNullable: false },
          { propertyName: 'tenant_id', type: 'int', isNullable: false },
          { propertyName: 'familyId', type: 'uuid', isNullable: false },
          { propertyName: 'name', type: 'varchar', isNullable: false },
          { propertyName: 'description', type: 'text', isNullable: true },
          { propertyName: 'version', type: 'int', isNullable: false, default: 1 },
          {
            propertyName: 'lifecycleStatus',
            type: 'enum',
            enum: Object.values(ProcedureTemplateLifecycle),
            isNullable: false,
            default: ProcedureTemplateLifecycle.DRAFT,
          },
          { propertyName: 'publishedAt', type: 'datetime', isNullable: true },
          { propertyName: 'retiredAt', type: 'datetime', isNullable: true },
          { propertyName: 'contentHash', type: 'char', isNullable: true },
        ],
        relations: [],
      },
    ],
    [
      Stage,
      {
        target: Stage,
        tableName: 'stages',
        columns: [
          { propertyName: 'id', type: 'uuid', isNullable: false },
          { propertyName: 'tenant_id', type: 'int', isNullable: false },
          { propertyName: 'name', type: 'varchar', isNullable: false },
          { propertyName: 'description', type: 'text', isNullable: true },
          { propertyName: 'order', type: 'int', isNullable: false },
          { propertyName: 'canBeSkipped', type: 'boolean', isNullable: false, default: false },
          { propertyName: 'canBeReentered', type: 'boolean', isNullable: false, default: false },
          { propertyName: 'templateId', type: 'uuid', isNullable: false },
        ],
        relations: [],
      },
    ],
    [
      Transition,
      {
        target: Transition,
        tableName: 'transitions',
        columns: [
          { propertyName: 'id', type: 'uuid', isNullable: false },
          { propertyName: 'tenant_id', type: 'int', isNullable: false },
          { propertyName: 'fromStageId', type: 'uuid', isNullable: false },
          { propertyName: 'toStageId', type: 'uuid', isNullable: false },
          { propertyName: 'type', type: 'varchar', isNullable: false, default: 'manual' },
          { propertyName: 'label', type: 'varchar', isNullable: true },
          { propertyName: 'isDefault', type: 'boolean', isNullable: false, default: false },
          { propertyName: 'requiresDecision', type: 'boolean', isNullable: false, default: false },
          { propertyName: 'requiresValidation', type: 'boolean', isNullable: false, default: false },
          { propertyName: 'templateId', type: 'uuid', isNullable: false },
        ],
        relations: [],
      },
    ],
    [
      Cycle,
      {
        target: Cycle,
        tableName: 'cycles',
        columns: [
          { propertyName: 'id', type: 'uuid', isNullable: false },
          { propertyName: 'tenant_id', type: 'int', isNullable: false },
          { propertyName: 'templateId', type: 'uuid', isNullable: false },
          { propertyName: 'fromStageId', type: 'uuid', isNullable: false },
          { propertyName: 'toStageId', type: 'uuid', isNullable: false },
          { propertyName: 'label', type: 'varchar', isNullable: true },
          { propertyName: 'condition', type: 'text', isNullable: true },
          { propertyName: 'maxLoops', type: 'int', isNullable: false, default: 1 },
        ],
        relations: [],
      },
    ],
  ]);
  const db = {
    getMetadata: (entity: any) =>
      metas.get(entity) ?? {
        target: entity,
        tableName: String(entity?.name ?? 'other'),
        columns: [],
        relations: [],
      },
  } as any;

  const store = new Map<any, any[]>([
    [ProcedureTemplate, []],
    [Stage, []],
    [Transition, []],
    [Cycle, []],
    [ReferenceProvenance, []],
    [ReferenceTenantBinding, []],
    [RolePermission, []],
    [Cabinet, [{ id: 11 }]],
    [ReferenceRevision, [{ id: 'rev-1', profile_id: 'prof-1' }]],
  ]);
  const ENTITY = Symbol('entity');
  let seq = 0;

  const list = (target: any) => {
    if (!store.has(target)) store.set(target, []);
    return store.get(target)!;
  };
  const match = (row: any, where: any = {}) =>
    Object.entries(where ?? {}).every(([k, v]) => row[k] === v);

  const hydrateTemplate = (tpl: any) => {
    const stages = list(Stage)
      .filter((s) => s.templateId === tpl.id)
      .map((s) => ({ ...s, subStages: [], config: null }));
    const transitions = list(Transition).filter((t) => t.templateId === tpl.id);
    const cycles = list(Cycle).filter((c) => c.templateId === tpl.id);
    return { ...tpl, stages, transitions, cycles };
  };

  const repoFor = (target: any): any => {
    const rows = list(target);
    const repo = {
      create: (input: any = {}) => {
        const row = { ...input };
        Object.defineProperty(row, ENTITY, { value: target, enumerable: false });
        return row;
      },
      save: async (input: any): Promise<any> => {
        if (Array.isArray(input)) {
          return Promise.all(input.map((row) => repo.save(row)));
        }
        if (target === ProcedureTemplate && !input.familyId) {
          throw new Error("Field 'family_id' doesn't have a default value");
        }
        const row = { ...input };
        Object.defineProperty(row, ENTITY, { value: target, enumerable: false });
        if (!row.id) row.id = `uuid-${++seq}`;
        const idx = rows.findIndex((r) => r.id === row.id);
        if (idx < 0) rows.push(row);
        else Object.assign(rows[idx], row);
        return idx < 0 ? row : rows[idx];
      },
      update: async (id: any, patch: any) => {
        if (target === ProcedureTemplate && Object.hasOwn(patch, 'isActive')) {
          throw new Error('Property "isActive" was not found in "ProcedureTemplate"');
        }
        const row = rows.find((r) => r.id === id);
        if (row) Object.assign(row, patch);
        return { affected: row ? 1 : 0 };
      },
      findOne: async (opts: any = {}) =>
        rows.find((r) => match(r, opts.where)) ?? null,
      find: async (opts: any = {}) =>
        rows.filter((r) => match(r, opts.where)),
      createQueryBuilder: () => {
        let maxVersion = 0;
        const qb: any = {
          withDeleted: () => qb,
          select: () => qb,
          where: (_sql: string, params: any = {}) => {
            if (target === ProcedureTemplate && params.familyId) {
              maxVersion = rows
                .filter((r) => r.familyId === params.familyId)
                .reduce((m, r) => Math.max(m, Number(r.version ?? 0)), 0);
            }
            return qb;
          },
          setLock: () => qb,
          leftJoinAndSelect: () => qb,
          getMany: async () => [...rows],
          getRawOne: async () => ({ version: maxVersion || null }),
        };
        return qb;
      },
    };
    return repo;
  };

  const em: any = {
    getRepository: repoFor,
    createQueryBuilder: () => ({
      insert: () => ({
        into: (target: any) => ({
          values: (rows: any[]) => ({
            execute: async () => repoFor(target).save(rows),
          }),
        }),
      }),
    }),
    findOneBy: async (target: any, where: any) =>
      list(target).find((r) => match(r, where)) ?? null,
    findOneByOrFail: async (target: any, where: any) => {
      const found = list(target).find((r) => match(r, where));
      if (!found) throw new Error('Not found');
      return found;
    },
    findOneOrFail: async (target: any, opts: any = {}) => {
      const found = list(target).find((r) => match(r, opts.where));
      if (!found) throw new Error('Not found');
      if (target === ProcedureTemplate && opts.relations?.length) {
        return hydrateTemplate(found);
      }
      return found;
    },
    find: async (target: any, opts: any = {}) =>
      list(target).filter((r) => match(r, opts.where)),
    findBy: async (target: any, where: any) =>
      list(target).filter((r) => match(r, where)),
    countBy: async (target: any, where: any) =>
      list(target).filter((r) => match(r, where)).length,
    create: (target: any, input: any) => repoFor(target).create(input),
    save: async (targetOrEntity: any, maybeEntity?: any) => {
      if (maybeEntity !== undefined) return repoFor(targetOrEntity).save(maybeEntity);
      const target = targetOrEntity?.[ENTITY];
      return repoFor(target).save(targetOrEntity);
    },
    remove: async (entity: any) => {
      const target = entity?.[ENTITY];
      const rows = list(target);
      const idx = rows.findIndex((r) => r.id === entity.id);
      if (idx >= 0) rows.splice(idx, 1);
      return entity;
    },
  };

  return { db, em, store };
}

describe('ReferenceData ProcedureTemplate lifecycle', () => {
  it('crée familyId, normalise les retours en cycles et publie un template issu d’une ancienne révision sans familyId', async () => {
    const { db, em, store } = buildMemoryDb();
    const registry = new ReferenceRegistry(db);
    const adapter = new ReferenceAdapter(registry, db);

    const legacyItems: ReferenceItem[] = [
      {
        kind: 'procedure_templates',
        key: 'Contentieux civil',
        active: true,
        values: {
          name: 'Contentieux civil',
          description: 'Standard',
          isActive: true,
        },
        links: {},
      },
      {
        kind: 'stages',
        key: 'stages:s1',
        active: true,
        values: { name: 'Ouverture', order: 0, canBeSkipped: false, canBeReentered: false },
        links: { templateId: { kind: 'procedure_templates', key: 'Contentieux civil' } },
      },
      {
        kind: 'stages',
        key: 'stages:s2',
        active: true,
        values: { name: 'Clôture', order: 1, canBeSkipped: false, canBeReentered: false },
        links: { templateId: { kind: 'procedure_templates', key: 'Contentieux civil' } },
      },
      {
        kind: 'transitions',
        key: 'transitions:fwd',
        active: true,
        values: { type: 'manual', label: null, isDefault: true, requiresDecision: false, requiresValidation: false },
        links: {
          templateId: { kind: 'procedure_templates', key: 'Contentieux civil' },
          fromStageId: { kind: 'stages', key: 'stages:s1' },
          toStageId: { kind: 'stages', key: 'stages:s2' },
        },
      },
      {
        kind: 'transitions',
        key: 'transitions:bwd',
        active: true,
        values: { type: 'manual', label: 'Retour', isDefault: false, requiresDecision: false, requiresValidation: false },
        links: {
          templateId: { kind: 'procedure_templates', key: 'Contentieux civil' },
          fromStageId: { kind: 'stages', key: 'stages:s2' },
          toStageId: { kind: 'stages', key: 'stages:s1' },
        },
      },
    ];

    const snapshot = await adapter.snapshot(11, legacyItems, em);
    const changes = adapter.changes(legacyItems, snapshot);
    await adapter.apply(11, 'rev-1', legacyItems, changes, [], em);

    const templates = store.get(ProcedureTemplate)!;
    expect(templates).toHaveLength(1);
    expect(templates[0].familyId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(templates[0].lifecycleStatus).toBe(ProcedureTemplateLifecycle.PUBLISHED);
    expect(templates[0].publishedAt).toBeInstanceOf(Date);
    expect(templates[0]).not.toHaveProperty('isActive');

    // La transition arrière a été convertie en cycle et l'empreinte correspond au graphe publié.
    expect(store.get(Transition)).toHaveLength(1);
    expect(store.get(Cycle)).toHaveLength(1);
    const hydrated = await em.findOneOrFail(ProcedureTemplate, {
      where: { id: templates[0].id },
      relations: ['stages', 'transitions', 'cycles'],
    });
    expect(templates[0].contentHash).toBe(
      hashProcedureTemplateSnapshot(buildProcedureTemplateSnapshot(hydrated)),
    );
  });

  it('retire la version précédente (RETIRED) sans toucher isActive lors d’une nouvelle version', async () => {
    const { db, em, store } = buildMemoryDb();
    const registry = new ReferenceRegistry(db);
    const adapter = new ReferenceAdapter(registry, db);

    const v1Items: ReferenceItem[] = [
      {
        kind: 'procedure_templates',
        key: 'Contentieux civil',
        active: true,
        values: { name: 'Contentieux civil', description: 'v1' },
        links: {},
      },
      {
        kind: 'stages',
        key: 'stages:s1',
        active: true,
        values: { name: 'Unique', order: 0, canBeSkipped: false, canBeReentered: false },
        links: { templateId: { kind: 'procedure_templates', key: 'Contentieux civil' } },
      },
    ];
    const s1 = await adapter.snapshot(11, v1Items, em);
    await adapter.apply(11, 'rev-1', v1Items, adapter.changes(v1Items, s1), [], em);

    const first = store.get(ProcedureTemplate)![0];
    const v2Items: ReferenceItem[] = [
      { ...v1Items[0], values: { name: 'Contentieux civil', description: 'v2' } },
      v1Items[1],
    ];
    const s2 = await adapter.snapshot(11, v2Items, em);
    await adapter.apply(11, 'rev-1', v2Items, adapter.changes(v2Items, s2), [], em);

    const templates = store.get(ProcedureTemplate)!;
    expect(templates).toHaveLength(2);
    expect(first.lifecycleStatus).toBe(ProcedureTemplateLifecycle.RETIRED);
    expect(first.retiredAt).toBeInstanceOf(Date);
    expect(templates[1].familyId).toBe(first.familyId);
    expect(templates[1].version).toBe(2);
    expect(templates[1].lifecycleStatus).toBe(ProcedureTemplateLifecycle.PUBLISHED);
  });

  it('accepte en validation les révisions legacy contenant isActive sur procedure_templates', () => {
    const { db } = buildMemoryDb();
    const registry = new ReferenceRegistry(db);
    const errors = registry.validate(
      [
        {
          kind: 'procedure_templates',
          key: 'T',
          active: true,
          values: { name: 'T', description: null, isActive: true },
          links: {},
        },
      ],
      new Set(),
    );
    expect(errors.filter((e) => e.includes('procedure_templates/T'))).toEqual([]);
  });
});
