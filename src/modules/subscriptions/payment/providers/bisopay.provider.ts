import { BadGatewayException, BadRequestException, Injectable } from '@nestjs/common';
import {
  InitiatePaymentInput,
  InitiatePaymentResult,
  ParsedWebhook,
  PaymentProvider,
  ProviderContext,
  VerifyPaymentInput,
  VerifyPaymentResult,
  WebhookRequest,
  headerValue,
} from '../payment-provider.interface';
import {
  hmacSha256Hex,
  providerFetch,
  safeEqualStrings,
} from './provider-http';

const DEFAULT_BASE_URL = 'https://bisopay-back.bisoft-solutions.com';
const SIGNATURE_TOLERANCE_S = 300;
const HANDLED_EVENTS = new Set(['payment.success', 'payment.failed']);
const MOBILE_MONEY_CHANNELS = new Set([
  'MTN_MOMO',
  'ORANGE_MONEY',
  'MOOV_MONEY',
  'AIRTEL_MONEY',
  'WAVE',
]);
const ALLOWED_CHANNELS = new Set([
  ...MOBILE_MONEY_CHANNELS,
  'CARD',
  'PAYPAL',
  'BANK_TRANSFER',
]);

export type BisoPayEnvironment = 'SANDBOX' | 'LIVE';

export interface BisoPayDepositPricingExample {
  amount: number;
  fees: number;
  customer_fee: number;
  merchant_fee_gain: number;
  customer_pays: number;
  merchant_receives: number;
}

export interface BisoPayDepositPricing {
  fee_bearer: 'MERCHANT' | 'CUSTOMER';
  fee_percent: number;
  fixed_fee: number;
  min_fee: number;
  merchant_fee: {
    mode: 'ADD' | 'REPLACE';
    fee_percent: number;
    fixed_fee: number;
    min_fee: number;
  } | null;
  example: BisoPayDepositPricingExample;
}

export interface BisoPayMethodCatalogItem {
  channel: string;
  label: string;
  icon_url: string | null;
  min_amount: number;
  max_amount: number;
  otp_required: boolean;
  customer_instructions: string | null;
  pricing: BisoPayDepositPricing | null;
}

export interface BisoPayCountryCatalog {
  country: string;
  name: string;
  currency: string;
  dial_code: string;
  methods: BisoPayMethodCatalogItem[];
}

export interface BisoPayTestNumber {
  country: string;
  channel: string;
  scenario: string;
  msisdn: string;
  outcome: string;
  description?: string;
}

export interface BisoPayCatalog {
  environment: BisoPayEnvironment;
  mode: 'sandbox' | 'live';
  countries: BisoPayCountryCatalog[];
  test_numbers: BisoPayTestNumber[];
}

function baseUrl(): string {
  return String(process.env.BISOPAY_API_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
}

function normalizeIconUrl(iconUrl: unknown): string | null {
  const raw = String(iconUrl ?? '').trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  return `${baseUrl()}${raw.startsWith('/') ? '' : '/'}${raw}`;
}

export function resolveBisoPayEnvironment(
  ctx: ProviderContext,
  preferred?: unknown,
): BisoPayEnvironment {
  const pref = String(preferred ?? '').trim().toUpperCase();
  if (pref === 'LIVE') return 'LIVE';
  if (pref === 'SANDBOX') return 'SANDBOX';
  return ctx.mode === 'live' ? 'LIVE' : 'SANDBOX';
}

export function selectBisoPaySecretKey(
  secrets: Record<string, string>,
  env: BisoPayEnvironment,
): string {
  if (env === 'LIVE') {
    const direct = String(secrets?.live_secret_key ?? '').trim();
    if (direct) return direct;
    const legacy = String(secrets?.secret_key ?? '').trim();
    return legacy.startsWith('sk_live_') ? legacy : '';
  }
  const direct = String(secrets?.sandbox_secret_key ?? '').trim();
  if (direct) return direct;
  const legacy = String(secrets?.secret_key ?? '').trim();
  return legacy.startsWith('sk_test_') ? legacy : '';
}

export function selectBisoPayWebhookSecret(
  secrets: Record<string, string>,
  env: BisoPayEnvironment,
): string {
  if (env === 'LIVE') {
    return String(secrets?.live_webhook_secret || secrets?.webhook_secret || '').trim();
  }
  return String(secrets?.sandbox_webhook_secret || secrets?.webhook_secret || '').trim();
}

/**
 * Vérifie l'en-tête `X-BisoPay-Signature` (t=…,v1=…) : HMAC-SHA256 de
 * `${t}.${corps brut}` avec le secret de webhook du mode concerné,
 * horodatage récent (<= 5 min).
 */
export function verifyBisoPaySignature(
  header: string | null,
  rawBody: Buffer | null,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!header || !rawBody || !secret) return false;
  const parts = header.split(',').map((p) => {
    const idx = p.indexOf('=');
    return idx >= 0 ? [p.slice(0, idx).trim(), p.slice(idx + 1).trim()] : [p.trim(), ''];
  });
  const timestamp = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!Number.isFinite(timestamp) || !timestamp || !signatures.length) return false;
  if (Math.abs(nowSeconds - timestamp) > SIGNATURE_TOLERANCE_S) return false;
  const expected = hmacSha256Hex(secret, `${timestamp}.${rawBody.toString('utf8')}`);
  return signatures.some((sig) => safeEqualStrings(sig, expected));
}

function mapBisoPayApiStatus(rawStatus: unknown): 'paid' | 'pending' | 'failed' {
  const numeric = typeof rawStatus === 'number' ? rawStatus : Number(rawStatus);
  if (Number.isFinite(numeric) && String(rawStatus).trim() !== '') {
    if (numeric === 3) return 'paid';
    if (numeric === 4 || numeric === 5 || numeric === 12) return 'failed';
    return 'pending';
  }
  const str = String(rawStatus ?? '').trim().toLowerCase();
  if (str === 'success' || str === 'paid') return 'paid';
  if (['failed', 'expired', 'disputed', 'cancelled', 'canceled', 'rejected'].includes(str)) {
    return 'failed';
  }
  return 'pending';
}

function mapBisoPayInitialStatus(
  rawStatus: unknown,
): 'paid' | 'processing' | 'awaiting_validation' | 'failed' {
  const str = String(rawStatus ?? '').trim().toLowerCase();
  if (str === 'success' || str === '3') return 'paid';
  if (str === 'awaiting_validation' || str === '2') return 'awaiting_validation';
  if (['failed', 'expired', '4', '12'].includes(str)) return 'failed';
  return 'processing';
}

function cleanMsisdn(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\D+/g, '');
}

/**
 * BisoPay (agrégateur multi-opérateurs CEMAC/UEMOA : MTN MoMo, Orange Money,
 * Wave, Moov, Airtel, Carte bancaire, PayPal, Virement bancaire).
 *
 * Double jeu de clés chiffrées (seules les clés secrètes `sk_` sont requises par l'API serveur) :
 *  - Sandbox : `sandbox_secret_key` (`sk_test_…`), `sandbox_webhook_secret` (facultatif)
 *  - Live    : `live_secret_key` (`sk_live_…`), `live_webhook_secret` (facultatif)
 *
 * Le basculement Sandbox ↔ Live depuis la console plateforme change immédiatement
 * la clé utilisée sans ré-saisie, tout en continuant de vérifier correctement
 * les transactions/webhooks de l'autre mode encore en transit.
 */
@Injectable()
export class BisoPayProvider implements PaymentProvider {
  readonly name = 'bisopay' as const;

  private authHeaders(ctx: ProviderContext, env: BisoPayEnvironment): Record<string, string> {
    const key = selectBisoPaySecretKey(ctx.secrets, env);
    if (!key) {
      throw new BadGatewayException(
        `BisoPay : clé secrète ${env === 'LIVE' ? 'Live (sk_live_…)' : 'Test (sk_test_…)'} non configurée.`,
      );
    }
    return { Authorization: `Bearer ${key}` };
  }

  /**
   * Catalogue temps réel des pays, moyens, limites, frais et numéros de test
   * Sandbox proposés par BisoPay pour le mode actif.
   */
  async getCatalog(
    input: { amount?: number; currency?: string; country?: string },
    ctx: ProviderContext,
  ): Promise<BisoPayCatalog> {
    const env = resolveBisoPayEnvironment(ctx);
    const params = new URLSearchParams({ operation: 'deposit' });
    if (input.amount && Number.isFinite(Number(input.amount)) && Number(input.amount) > 0) {
      params.set('amount', String(Math.round(Number(input.amount))));
    }
    if (input.country) {
      params.set('country', String(input.country).trim().toUpperCase());
    }
    const res = await providerFetch('BisoPay', `${baseUrl()}/payment/methods?${params.toString()}`, {
      headers: this.authHeaders(ctx, env),
    });
    if (!res.ok || !res.data?.data) {
      throw new BadGatewayException(
        `BisoPay : ${res.data?.message ?? `impossible de charger les moyens (${res.status})`}`,
      );
    }
    const payload = res.data.data;
    const rawCountries: any[] = Array.isArray(payload.countries) ? payload.countries : [];
    const normalizedCountries: BisoPayCountryCatalog[] = rawCountries
      .map((c) => {
        const methods: BisoPayMethodCatalogItem[] = (Array.isArray(c.methods) ? c.methods : [])
          .filter((m: any) => m?.operations?.deposit?.available)
          .map((m: any) => {
            const dep = m.operations.deposit;
            return {
              channel: String(m.channel),
              label: String(m.label ?? m.channel),
              icon_url: normalizeIconUrl(m.icon_url),
              min_amount: Number(dep.min_amount ?? 0),
              max_amount: Number(dep.max_amount ?? 0),
              otp_required: !!dep.otp_required,
              customer_instructions: dep.customer_instructions ?? null,
              pricing: dep.pricing ?? null,
            };
          });
        return {
          country: String(c.country ?? '').toUpperCase(),
          name: String(c.name ?? c.country ?? ''),
          currency: String(c.currency ?? 'XAF').toUpperCase(),
          dial_code: String(c.dial_code ?? ''),
          methods,
        };
      })
      .filter((c) => c.methods.length > 0);

    const targetCurrency = input.currency ? String(input.currency).trim().toUpperCase() : null;
    const filtered =
      targetCurrency && normalizedCountries.some((c) => c.currency === targetCurrency)
        ? normalizedCountries.filter((c) => c.currency === targetCurrency)
        : normalizedCountries;

    const resolvedEnv: BisoPayEnvironment =
      String(payload.environment ?? env).toUpperCase() === 'LIVE' ? 'LIVE' : 'SANDBOX';

    const allowedCountryCodes = new Set(filtered.map((c) => c.country));
    const testNumbers: BisoPayTestNumber[] =
      resolvedEnv === 'SANDBOX' && Array.isArray(payload.test_numbers)
        ? payload.test_numbers
            .filter((t: any) => allowedCountryCodes.has(String(t.country ?? '').toUpperCase()))
            .map((t: any) => ({
              country: String(t.country ?? '').toUpperCase(),
              channel: String(t.channel ?? ''),
              scenario: String(t.scenario ?? ''),
              msisdn: String(t.msisdn ?? ''),
              outcome: String(t.outcome ?? ''),
              description: t.description ? String(t.description) : undefined,
            }))
        : [];

    return {
      environment: resolvedEnv,
      mode: resolvedEnv === 'LIVE' ? 'live' : 'sandbox',
      countries: filtered,
      test_numbers: testNumbers,
    };
  }

  async initiate(input: InitiatePaymentInput, ctx: ProviderContext): Promise<InitiatePaymentResult> {
    const env = resolveBisoPayEnvironment(ctx);
    const channel = String(input.channel ?? ctx.publicConfig?.default_channel ?? '').trim().toUpperCase();
    if (!channel || !ALLOWED_CHANNELS.has(channel)) {
      throw new BadRequestException(
        'Choisissez un canal de paiement BisoPay (MTN_MOMO, ORANGE_MONEY, WAVE, CARD, PAYPAL…).',
      );
    }
    const msisdn = cleanMsisdn(input.msisdn ?? input.customer.phone);
    if (MOBILE_MONEY_CHANNELS.has(channel) && msisdn.length < 8) {
      throw new BadRequestException(
        'Indiquez un numéro Mobile Money valide au format international (ex. 237670000001).',
      );
    }

    const country = String(input.country ?? ctx.publicConfig?.default_country ?? 'CM')
      .trim()
      .toUpperCase();
    const amount = Math.round(Number(input.amount));
    const body: Record<string, any> = {
      channel,
      amount,
      country,
      currency: String(input.currency || 'XAF').toUpperCase(),
      external_order_id: input.reference,
      description: String(input.description ?? 'Paiement KabySoft').slice(0, 190),
      return_url: input.returnUrl,
    };
    if (msisdn) body.msisdn = msisdn;
    if (input.customer.name) body.customer_name = input.customer.name.slice(0, 120);
    if (input.customer.email) body.customer_email = input.customer.email.slice(0, 120);

    const res = await providerFetch('BisoPay', `${baseUrl()}/payment/deposit`, {
      headers: this.authHeaders(ctx, env),
      json: body,
    });

    const data = res.data?.data;
    if (!res.ok || !data?.transactionId) {
      const msg = res.data?.message ?? `erreur ${res.status}`;
      if (res.status === 400) {
        throw new BadRequestException(`BisoPay : ${msg}`);
      }
      throw new BadGatewayException(`BisoPay : ${msg}`);
    }

    const initialStatus = mapBisoPayInitialStatus(data.status);
    return {
      reference: input.reference,
      checkoutUrl: data.checkoutUrl ?? null,
      providerReference: String(data.transactionId),
      status: initialStatus,
      bankTransferRef: data.bankTransferRef ?? null,
      environment: env,
      channel: String(data.channel ?? channel),
      feeBreakdown: {
        fee: data.fee !== undefined ? Number(data.fee) : undefined,
        customer_fee: data.customerFee !== undefined ? Number(data.customerFee) : undefined,
        merchant_fee: data.merchantFee !== undefined ? Number(data.merchantFee) : undefined,
        total_charged: data.totalCharged !== undefined ? Number(data.totalCharged) : undefined,
        net_credited: data.netCredited !== undefined ? Number(data.netCredited) : undefined,
      },
      failureReason: data.failureReason ?? data.failure_reason ?? null,
      raw: {
        ...data,
        environment: env,
      },
    };
  }

  async verify(input: VerifyPaymentInput, ctx: ProviderContext): Promise<VerifyPaymentResult> {
    if (!input.providerReference) return { status: 'pending' };
    const env = resolveBisoPayEnvironment(ctx, input.payload?.environment);
    const headers = this.authHeaders(ctx, env);
    const id = encodeURIComponent(input.providerReference);

    let res = await providerFetch('BisoPay', `${baseUrl()}/payment/transaction/${id}`, {
      headers,
    });
    if (!res.ok) {
      throw new BadGatewayException(`BisoPay : ${res.data?.message ?? `erreur ${res.status}`}`);
    }
    let tx = res.data?.data ?? {};
    const numStatus = Number(tx.status);

    // Si la transaction est encore en attente/en cours (0 ou 1), on demande une
    // revérification active auprès du réseau opérateur via POST /verify.
    if (numStatus === 0 || numStatus === 1) {
      const refreshed = await providerFetch(
        'BisoPay',
        `${baseUrl()}/payment/transaction/${id}/verify`,
        { method: 'POST', headers },
      ).catch(() => null);
      if (refreshed?.ok && refreshed.data?.data) {
        tx = refreshed.data.data;
      }
    }

    const status = mapBisoPayApiStatus(tx.status);
    const finalNum = Number(tx.status);
    const defaultFailure =
      finalNum === 12
        ? 'Transaction expirée sans réponse du payeur'
        : finalNum === 5
          ? 'Transaction en litige'
          : finalNum === 4
            ? 'Paiement refusé par l’opérateur'
            : null;

    return {
      status,
      amount: tx.amount !== undefined && tx.amount !== null ? Number(tx.amount) : null,
      currency: tx.currency ? String(tx.currency).toUpperCase() : null,
      channel: tx.channel ? String(tx.channel) : null,
      failureReason: status === 'failed' ? (tx.failure_reason ?? defaultFailure) : null,
      raw: {
        id: tx.id,
        external_order_id: tx.external_order_id,
        status: tx.status,
        channel: tx.channel,
        country: tx.country,
        currency: tx.currency,
        environment: tx.environment ?? env,
        amount: tx.amount,
        fee_amount: tx.fee_amount,
        customer_fee_amount: tx.customer_fee_amount,
        merchant_fee_amount: tx.merchant_fee_amount,
        merchant_fee_mode: tx.merchant_fee_mode,
        net_amount: tx.net_amount,
        failure_reason: tx.failure_reason ?? null,
        completed_at: tx.completed_at ?? null,
      },
    };
  }

  async parseWebhook(req: WebhookRequest, ctx: ProviderContext): Promise<ParsedWebhook> {
    const body = req.body ?? {};
    const event = String(
      body.event ?? headerValue(req.headers, 'x-bisopay-event') ?? '',
    ).trim();
    const headerEnv = headerValue(req.headers, 'x-bisopay-environment');
    const bodyEnv =
      body.environment ?? (typeof body.livemode === 'boolean' ? (body.livemode ? 'LIVE' : 'SANDBOX') : null);
    const env = resolveBisoPayEnvironment(ctx, headerEnv || bodyEnv);
    const secret = selectBisoPayWebhookSecret(ctx.secrets, env);
    const signatureValid = verifyBisoPaySignature(
      headerValue(req.headers, 'x-bisopay-signature'),
      req.rawBody,
      secret,
    );
    const data = body.data ?? {};
    return {
      signatureValid,
      eventId: String(body.id ?? `bisopay-${event}-${data.transaction_id ?? Date.now()}`).slice(
        0,
        191,
      ),
      reference: data.external_order_id ? String(data.external_order_id) : null,
      providerReference: data.transaction_id ? String(data.transaction_id) : null,
      ignore: !HANDLED_EVENTS.has(event),
      raw: {
        id: body.id,
        event,
        environment: env,
        livemode: env === 'LIVE',
        transaction_id: data.transaction_id ?? null,
        external_order_id: data.external_order_id ?? null,
        channel: data.channel ?? null,
        status: data.status ?? null,
        failure_reason: data.failure_reason ?? null,
      },
    };
  }

  async testConnection(ctx: ProviderContext) {
    const env = resolveBisoPayEnvironment(ctx);
    const key = selectBisoPaySecretKey(ctx.secrets, env);
    if (!key) {
      return {
        ok: false,
        message: `Renseignez la clé secrète ${env === 'LIVE' ? 'Live (sk_live_…)' : 'Test (sk_test_…)'}.`,
      };
    }
    const res = await providerFetch(
      'BisoPay',
      `${baseUrl()}/payment/methods?operation=deposit&amount=10000`,
      { headers: { Authorization: `Bearer ${key}` } },
    );
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `Clé ${env === 'LIVE' ? 'Live' : 'Sandbox'} refusée par BisoPay (${res.data?.message ?? res.status}).`,
      };
    }
    if (!res.ok || !res.data?.data) {
      return {
        ok: false,
        message: `Réponse inattendue de BisoPay (${res.data?.message ?? res.status}).`,
      };
    }
    const countries: any[] = Array.isArray(res.data.data.countries) ? res.data.data.countries : [];
    const channels = new Set<string>();
    for (const c of countries) {
      for (const m of c.methods ?? []) {
        if (m?.operations?.deposit?.available && m.channel) channels.add(String(m.channel));
      }
    }
    const reportedEnv = String(res.data.data.environment ?? env).toUpperCase();
    return {
      ok: true,
      message: `Connexion BisoPay validée (${reportedEnv}) — ${countries.length} pays, ${channels.size} canaux actifs (${[...channels].join(', ')}).`,
    };
  }
}
