import { ReferenceDataService } from './reference-data.service';

describe('ReferenceDataService.provisionDeferredCabinet', () => {
  function build(opts: { binding?: any; roleCount?: number; cabinet?: any }) {
    const db: any = {
      manager: {
        findOneBy: jest.fn(async (entity: any) => {
          if (entity?.name === 'ReferenceTenantBinding') return opts.binding ?? null;
          return opts.cabinet === undefined ? { id: 9, reference_profile_id: null } : opts.cabinet;
        }),
      },
      query: jest.fn(async () => [{ n: String(opts.roleCount ?? 0) }]),
    };
    const service = new ReferenceDataService(
      db,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
    );
    const init = jest
      .spyOn(service, 'initializeCabinet')
      .mockResolvedValue(true);
    return { service, db, init };
  }

  it('initialise un cabinet sans rôle ni rattachement', async () => {
    const { service, init } = build({});
    await expect(service.provisionDeferredCabinet(9)).resolves.toBe(true);
    expect(init).toHaveBeenCalledWith(9, undefined);
  });

  it('transmet le profil de référentiel du cabinet', async () => {
    const { service, init } = build({
      cabinet: { id: 9, reference_profile_id: 'profile-x' },
    });
    await service.provisionDeferredCabinet(9);
    expect(init).toHaveBeenCalledWith(9, 'profile-x');
  });

  it('ne touche jamais un cabinet déjà rattaché à un profil', async () => {
    const { service, init } = build({ binding: { cabinet_id: 9 } });
    await expect(service.provisionDeferredCabinet(9)).resolves.toBe(false);
    expect(init).not.toHaveBeenCalled();
  });

  it('ne touche jamais un cabinet existant qui possède déjà des rôles', async () => {
    const { service, init } = build({ roleCount: 12 });
    await expect(service.provisionDeferredCabinet(9)).resolves.toBe(false);
    expect(init).not.toHaveBeenCalled();
  });

  it('ignore un cabinet introuvable', async () => {
    const { service, init } = build({ cabinet: null });
    await expect(service.provisionDeferredCabinet(9)).resolves.toBe(false);
    expect(init).not.toHaveBeenCalled();
  });
});
