import { buildCabinetUrl } from './cabinet-url.util';

describe('buildCabinetUrl', () => {
  const ENV_KEYS = [
    'APP_FRONTEND_URL',
    'FRONTEND_URL',
    'CORS_ORIGINS',
    'BASE_DOMAIN',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it('uses APP_FRONTEND_URL in path mode even when BASE_DOMAIN is unset or empty', () => {
    process.env.APP_FRONTEND_URL = 'https://dev.cabisoft-manager.com/';
    process.env.BASE_DOMAIN = '';

    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'path' }),
    ).toBe('https://dev.cabisoft-manager.com/t/nv31ni6t');
  });

  it('falls back to FRONTEND_URL and then CORS_ORIGINS in path mode', () => {
    process.env.APP_FRONTEND_URL = '   ';
    process.env.CORS_ORIGINS =
      'https://dev.cabisoft-manager.com, https://cabisoft-manager.com';

    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'path' }),
    ).toBe('https://dev.cabisoft-manager.com/t/nv31ni6t');

    process.env.FRONTEND_URL = 'https://cabisoft-manager.com/';
    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'path' }),
    ).toBe('https://cabisoft-manager.com/t/nv31ni6t');
  });

  it('falls back to BASE_DOMAIN in path mode when no frontend URL is set', () => {
    process.env.BASE_DOMAIN = 'cabisoft-manager.com';

    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'path' }),
    ).toBe('https://cabisoft-manager.com/t/nv31ni6t');
  });

  it('uses http://localhost:3000 as local fallback in path mode', () => {
    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'path' }),
    ).toBe('http://localhost:3000/t/nv31ni6t');
  });

  it('uses BASE_DOMAIN for subdomain routing and strips accidental schemes', () => {
    process.env.BASE_DOMAIN = 'https://cabisoft-manager.com/';

    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'subdomain' }),
    ).toBe('https://nv31ni6t.cabisoft-manager.com');
  });

  it('derives subdomain host from APP_FRONTEND_URL when BASE_DOMAIN is empty', () => {
    process.env.APP_FRONTEND_URL = 'https://dev.cabisoft-manager.com';
    process.env.BASE_DOMAIN = '';

    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'subdomain' }),
    ).toBe('https://nv31ni6t.dev.cabisoft-manager.com');
  });

  it('uses http:// for localhost subdomain fallback', () => {
    expect(
      buildCabinetUrl({ code: 'nv31ni6t', routing_mode: 'subdomain' }),
    ).toBe('http://nv31ni6t.localhost:3000');
  });
});
