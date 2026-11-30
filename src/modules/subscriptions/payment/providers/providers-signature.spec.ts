/**
 * Vérification des signatures de webhooks : une notification falsifiée ne doit
 * jamais être acceptée (le statut est de toute façon relu via l'API).
 */
import { describe, expect, it } from '@jest/globals';
import { createHmac } from 'crypto';
import { StripeProvider, verifyStripeSignature, toMinorUnits } from './stripe.provider';
import { NotchPayProvider } from './notchpay.provider';
import { CinetPayProvider } from './cinetpay.provider';
import {
  BisoPayProvider,
  selectBisoPaySecretKey,
  verifyBisoPaySignature,
} from './bisopay.provider';
import { PROVIDER_SECRET_FIELDS } from '../payment-methods.service';

const hmac = (secret: string, payload: string | Buffer) =>
  createHmac('sha256', secret).update(payload).digest('hex');

describe('Stripe', () => {
  const secret = 'whsec_test';
  const body = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' }));
  const now = 1_800_000_000;

  it('accepte une signature valide et récente', () => {
    const header = `t=${now},v1=${hmac(secret, `${now}.${body.toString()}`)}`;
    expect(verifyStripeSignature(header, body, secret, now + 10)).toBe(true);
  });

  it('refuse un corps modifié', () => {
    const header = `t=${now},v1=${hmac(secret, `${now}.${body.toString()}`)}`;
    expect(verifyStripeSignature(header, Buffer.from('{"id":"evt_2"}'), secret, now)).toBe(false);
  });

  it('refuse une signature trop ancienne (rejeu)', () => {
    const header = `t=${now},v1=${hmac(secret, `${now}.${body.toString()}`)}`;
    expect(verifyStripeSignature(header, body, secret, now + 3600)).toBe(false);
  });

  it('refuse sans secret configuré', async () => {
    const parsed = await new StripeProvider().parseWebhook(
      { headers: { 'stripe-signature': `t=${now},v1=abc` }, rawBody: body, body: JSON.parse(body.toString()) },
      { methodCode: 'stripe', mode: 'sandbox', secrets: {}, publicConfig: {} },
    );
    expect(parsed.signatureValid).toBe(false);
  });

  it('convertit les montants selon la devise', () => {
    expect(toMinorUnits(9900, 'XAF')).toBe(9900);
    expect(toMinorUnits(19.99, 'EUR')).toBe(1999);
  });
});

describe('NotchPay', () => {
  const ctx = { methodCode: 'notchpay', mode: 'sandbox' as const, secrets: { webhook_hash: 'hash_key' }, publicConfig: {} };
  const payload = { event: 'payment.complete', id: 'evt_n1', data: { reference: 'trx.1', merchant_reference: 'KS1-AB' } };
  const raw = Buffer.from(JSON.stringify(payload));

  it('accepte la signature HMAC du corps brut', async () => {
    const parsed = await new NotchPayProvider().parseWebhook(
      { headers: { 'x-notch-signature': hmac('hash_key', raw) }, rawBody: raw, body: payload },
      ctx,
    );
    expect(parsed.signatureValid).toBe(true);
    expect(parsed.reference).toBe('KS1-AB');
    expect(parsed.providerReference).toBe('trx.1');
  });

  it('refuse une signature falsifiée', async () => {
    const parsed = await new NotchPayProvider().parseWebhook(
      { headers: { 'x-notch-signature': 'deadbeef' }, rawBody: raw, body: payload },
      ctx,
    );
    expect(parsed.signatureValid).toBe(false);
  });
});

describe('CinetPay', () => {
  const ctx = { methodCode: 'cinetpay', mode: 'sandbox' as const, secrets: { apikey: 'k', site_id: 's', secret_key: 'sk' }, publicConfig: {} };
  const body = { cpm_site_id: 's', cpm_trans_id: 'KS2-CD', cpm_trans_date: '2026-10-13 10:00:00', cpm_amount: '9900', cpm_currency: 'XAF' };

  it('vérifie le jeton x-token (HMAC des champs ordonnés)', async () => {
    const token = hmac('sk', 's' + 'KS2-CD' + '2026-10-13 10:00:00' + '9900' + 'XAF');
    const parsed = await new CinetPayProvider().parseWebhook({ headers: { 'x-token': token }, rawBody: null, body }, ctx);
    expect(parsed.signatureValid).toBe(true);
    expect(parsed.reference).toBe('KS2-CD');
  });

  it('refuse un jeton invalide', async () => {
    const parsed = await new CinetPayProvider().parseWebhook({ headers: { 'x-token': 'faux' }, rawBody: null, body }, ctx);
    expect(parsed.signatureValid).toBe(false);
  });

  it('ignore le ping de vérification d’URL', async () => {
    const parsed = await new CinetPayProvider().parseWebhook({ headers: {}, rawBody: null, body: {} }, ctx);
    expect(parsed.ignore).toBe(true);
  });
});

describe('BisoPay', () => {
  const sandboxSecret = 'whsec_sandbox_123';
  const liveSecret = 'whsec_live_456';
  const ctx = {
    methodCode: 'bisopay',
    mode: 'sandbox' as const,
    secrets: {
      sandbox_secret_key: 'sk_test_abc',
      sandbox_webhook_secret: sandboxSecret,
      live_secret_key: 'sk_live_xyz',
      live_webhook_secret: liveSecret,
    },
    publicConfig: { default_country: 'CM' },
  };
  const payload = {
    id: 'evt_bp_1',
    event: 'payment.success',
    environment: 'SANDBOX',
    livemode: false,
    data: {
      transaction_id: 'TR-1794561131258-LCP8J8',
      external_order_id: 'KS42-ABCD',
      channel: 'MTN_MOMO',
      status: 'success',
    },
  };
  const raw = Buffer.from(JSON.stringify(payload));
  const now = 1_800_000_000;

  it('vérifie la signature X-BisoPay-Signature (HMAC-SHA256 + fenêtre 5 min)', () => {
    const header = `t=${now},v1=${hmac(sandboxSecret, `${now}.${raw.toString()}`)}`;
    expect(verifyBisoPaySignature(header, raw, sandboxSecret, now + 15)).toBe(true);
    expect(verifyBisoPaySignature(header, raw, sandboxSecret, now + 600)).toBe(false);
    expect(verifyBisoPaySignature(header, Buffer.from('{"id":"tampered"}'), sandboxSecret, now)).toBe(false);
  });

  it('sélectionne automatiquement la clé secrète et le secret webhook selon SANDBOX vs LIVE', async () => {
    expect(selectBisoPaySecretKey(ctx.secrets, 'SANDBOX')).toBe('sk_test_abc');
    expect(selectBisoPaySecretKey(ctx.secrets, 'LIVE')).toBe('sk_live_xyz');

    const livePayload = { ...payload, id: 'evt_bp_live', environment: 'LIVE', livemode: true };
    const liveRaw = Buffer.from(JSON.stringify(livePayload));
    const ts = Math.floor(Date.now() / 1000);
    const sig = `t=${ts},v1=${hmac(liveSecret, `${ts}.${liveRaw.toString()}`)}`;

    // Même si la méthode est en mode sandbox, un webhook LIVE entrant est vérifié avec live_webhook_secret.
    const parsed = await new BisoPayProvider().parseWebhook(
      {
        headers: {
          'x-bisopay-signature': sig,
          'x-bisopay-event': 'payment.success',
          'x-bisopay-environment': 'LIVE',
        },
        rawBody: liveRaw,
        body: livePayload,
      },
      ctx,
    );
    expect(parsed.signatureValid).toBe(true);
    expect(parsed.ignore).toBe(false);
    expect(parsed.reference).toBe('KS42-ABCD');
    expect(parsed.providerReference).toBe('TR-1794561131258-LCP8J8');
  });

  it('ignore les événements payout.* et rejette une signature falsifiée', async () => {
    const payoutPayload = { ...payload, event: 'payout.success' };
    const payoutRaw = Buffer.from(JSON.stringify(payoutPayload));
    const parsed = await new BisoPayProvider().parseWebhook(
      {
        headers: {
          'x-bisopay-signature': `t=${Math.floor(Date.now() / 1000)},v1=bad`,
          'x-bisopay-event': 'payout.success',
          'x-bisopay-environment': 'SANDBOX',
        },
        rawBody: payoutRaw,
        body: payoutPayload,
      },
      ctx,
    );
    expect(parsed.signatureValid).toBe(false);
    expect(parsed.ignore).toBe(true);
  });

  it('n’exige que sk_test_ / sk_live_ (aucune clé publique pk_, secret webhook facultatif)', () => {
    const spec = PROVIDER_SECRET_FIELDS.bisopay;
    const keys = spec.fields.map((f) => f.key);
    expect(keys).not.toContain('sandbox_public_key');
    expect(keys).not.toContain('live_public_key');
    expect(spec.requiredByMode).toEqual({
      sandbox: ['sandbox_secret_key'],
      live: ['live_secret_key'],
    });
  });
});
