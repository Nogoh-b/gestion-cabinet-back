import { frontendPublicUrl } from '../subscriptions/payment/payment-methods.service';
import type { Cabinet } from './entities/cabinet.entity';

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized.endsWith('.localhost')
  );
}

function parseOrigin(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      return new URL(trimmed);
    }
    const host = trimmed.replace(/\/.*$/, '');
    if (!host) return null;
    const hostname = host.startsWith('[')
      ? host.slice(1, host.indexOf(']') > 0 ? host.indexOf(']') : undefined)
      : host.split(':')[0];
    const protocol = isLocalHostname(hostname) ? 'http:' : 'https:';
    return new URL(`${protocol}//${host}`);
  } catch {
    return null;
  }
}

/**
 * Construit l'URL publique d'accès au cabinet selon son mode de routage.
 *
 * - Mode `path` (défaut) : utilise l'URL publique du front (`APP_FRONTEND_URL`,
 *   sinon `FRONTEND_URL`, sinon première origine `CORS_ORIGINS`), avec repli
 *   sur `BASE_DOMAIN` puis `http://localhost:3000`.
 * - Mode `subdomain` : utilise `BASE_DOMAIN`, avec repli sur l'hôte de l'URL
 *   publique du front puis `http://<code>.localhost:3000`.
 */
export function buildCabinetUrl(
  cabinet: Pick<Cabinet, 'code' | 'routing_mode'>,
): string {
  const baseDomain = (process.env.BASE_DOMAIN ?? '').trim();
  const frontUrl = frontendPublicUrl();

  if (cabinet.routing_mode === 'subdomain') {
    const target = parseOrigin(baseDomain) ?? parseOrigin(frontUrl);
    if (target) {
      return `${target.protocol}//${cabinet.code}.${target.host}`;
    }
    return `http://${cabinet.code}.localhost:3000`;
  }

  if (frontUrl) {
    return `${frontUrl}/t/${cabinet.code}`;
  }

  const domainOrigin = parseOrigin(baseDomain);
  if (domainOrigin) {
    return `${domainOrigin.origin}/t/${cabinet.code}`;
  }

  return `http://localhost:3000/t/${cabinet.code}`;
}
