import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { Repository } from 'typeorm';

import { SubscriptionPayment } from '../entities/subscription-payment.entity';
import { PaymentMethod } from './entities/payment-method.entity';
import { PaymentMethodsService, apiPublicUrl } from './payment-methods.service';
import { PaymentProviderRegistry } from './payment-provider.registry';
import { VerifyPaymentResult } from './payment-provider.interface';
import { BisoPayCatalog, BisoPayProvider } from './providers/bisopay.provider';

export type PaymentReturnContext = 'onboarding' | 'abonnement' | 'suspended';

export interface PaymentStartOptions {
  channel?: string | null;
  country?: string | null;
  msisdn?: string | null;
  returnContext?: PaymentReturnContext | null;
}

export interface PaymentStartResult {
  payment_id: number;
  kind: 'gateway' | 'manual';
  method: string;
  provider: string | null;
  reference: string | null;
  provider_reference?: string | null;
  checkout_url: string | null;
  amount: number;
  currency: string;
  /** Statut renvoyé dès l'initiation (ex. BisoPay : paid, processing, awaiting_validation, failed). */
  status?: 'pending' | 'processing' | 'awaiting_validation' | 'paid' | 'failed';
  channel?: string | null;
  environment?: 'SANDBOX' | 'LIVE' | null;
  bank_transfer_ref?: string | null;
  fee_breakdown?: {
    fee?: number;
    customer_fee?: number;
    merchant_fee?: number;
    total_charged?: number;
    net_credited?: number;
  } | null;
  failure_reason?: string | null;
  /** Moyens manuels : instructions, RIB, numéros… */
  instructions: Record<string, any> | null;
}

export interface PaymentCustomer {
  email: string | null;
  name: string | null;
  phone: string | null;
}

/**
 * Façade passerelles : démarre un paiement avec le moyen choisi (session en
 * ligne ou instructions manuelles) et relit l'état d'une transaction.
 */
@Injectable()
export class PaymentGatewayService {
  constructor(
    private readonly registry: PaymentProviderRegistry,
    private readonly methods: PaymentMethodsService,
    private readonly bisopay: BisoPayProvider,
    @InjectRepository(SubscriptionPayment)
    private readonly payRepo: Repository<SubscriptionPayment>,
  ) {}

  async getBisoPayCatalog(input: { amount?: number; currency?: string; country?: string }): Promise<BisoPayCatalog> {
    const method = await this.methods.resolveForPayment('bisopay');
    const ctx = await this.methods.contextFor(method);
    return this.bisopay.getCatalog(input, ctx);
  }

  async start(
    payment: SubscriptionPayment,
    method: PaymentMethod,
    customer: PaymentCustomer,
    description: string,
    options?: PaymentStartOptions,
  ): Promise<PaymentStartResult> {
    const amount = Number(payment.amount);
    if (amount < Number(method.min_amount ?? 0)) {
      throw new BadRequestException('Montant inférieur au minimum accepté par ce moyen de paiement.');
    }
    if (method.currencies?.length && !method.currencies.includes(payment.currency)) {
      throw new BadRequestException(`Ce moyen de paiement n'accepte pas la devise ${payment.currency}.`);
    }

    payment.payment_method_id = method.id ?? null;
    payment.method = method.code.slice(0, 30);
    payment.fee_amount = this.methods.feeFor(method, amount);
    payment.failure_reason = null;

    if (method.kind === 'manual') {
      payment.provider = null;
      payment.reference = null;
      payment.provider_reference = null;
      payment.checkout_url = null;
      await this.payRepo.save(payment);
      return {
        payment_id: payment.id,
        kind: 'manual',
        method: method.code,
        provider: null,
        reference: null,
        checkout_url: null,
        amount,
        currency: payment.currency,
        status: 'pending',
        instructions: { label: method.label, ...(method.public_config ?? {}) },
      };
    }

    const provider = this.registry.get(method.provider);
    const ctx = await this.methods.contextFor(method);
    const reference = `KS${payment.id}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const api = apiPublicUrl();
    const ctxSuffix =
      options?.returnContext && ['onboarding', 'abonnement', 'suspended'].includes(options.returnContext)
        ? `&ctx=${encodeURIComponent(options.returnContext)}`
        : '';
    const returnBase = `${api}/payments/return/${provider.name}?ref=${encodeURIComponent(reference)}${ctxSuffix}`;
    const res = await provider.initiate(
      {
        paymentId: payment.id,
        cabinetId: payment.cabinet_id,
        amount,
        currency: payment.currency,
        reference,
        description,
        customer,
        returnUrl:
          provider.name === 'stripe' ? `${returnBase}&session_id={CHECKOUT_SESSION_ID}` : returnBase,
        cancelUrl: `${returnBase}&cancelled=1`,
        notifyUrl: `${api}/payments/webhooks/${provider.name}`,
        channel: options?.channel ?? null,
        country: options?.country ?? null,
        msisdn: options?.msisdn ?? null,
      },
      ctx,
    );
    payment.provider = provider.name;
    payment.reference = res.reference;
    payment.provider_reference = res.providerReference ?? null;
    payment.checkout_url = res.checkoutUrl?.slice(0, 512) ?? null;
    if (res.feeBreakdown?.fee !== undefined && Number.isFinite(res.feeBreakdown.fee)) {
      payment.fee_amount = Math.round(res.feeBreakdown.fee * 100) / 100;
    }
    if (res.status === 'failed' && res.failureReason) {
      payment.failure_reason = String(res.failureReason).slice(0, 255);
    }
    payment.provider_payload = res.raw ?? null;
    await this.payRepo.save(payment);
    return {
      payment_id: payment.id,
      kind: 'gateway',
      method: method.code,
      provider: provider.name,
      reference: res.reference,
      provider_reference: res.providerReference ?? null,
      checkout_url: res.checkoutUrl ?? null,
      amount,
      currency: payment.currency,
      status: res.status ?? 'processing',
      channel: res.channel ?? options?.channel ?? null,
      environment: res.environment ?? null,
      bank_transfer_ref: res.bankTransferRef ?? null,
      fee_breakdown: res.feeBreakdown ?? null,
      failure_reason: res.failureReason ?? null,
      instructions: null,
    };
  }

  /** État de la transaction auprès de la passerelle (null si non applicable). */
  async verify(payment: SubscriptionPayment): Promise<VerifyPaymentResult | null> {
    if (!payment.provider || !payment.reference || !this.registry.has(payment.provider)) {
      return null;
    }
    const provider = this.registry.get(payment.provider);
    const method =
      (await this.methods.findById(payment.payment_method_id)) ??
      (provider.name === 'test'
        ? await this.methods.resolveForPayment('test')
        : await this.methods.findByProvider(provider.name));
    if (!method) return null;
    const ctx = await this.methods.contextFor(method);
    return provider.verify(
      {
        reference: payment.reference,
        providerReference: payment.provider_reference,
        payload: payment.provider_payload,
      },
      ctx,
    );
  }

  /** Remboursement via l'API de la passerelle, si elle le permet. */
  async refundViaProvider(payment: SubscriptionPayment, amount: number) {
    if (!payment.provider || !this.registry.has(payment.provider)) {
      return { ok: false, message: 'Aucune passerelle associée à ce paiement.' };
    }
    const provider = this.registry.get(payment.provider);
    if (!provider.refund) {
      return { ok: false, message: `Remboursement automatique indisponible pour ${provider.name}.` };
    }
    const method =
      (await this.methods.findById(payment.payment_method_id)) ??
      (await this.methods.findByProvider(provider.name));
    if (!method) return { ok: false, message: 'Moyen de paiement introuvable.' };
    return provider.refund(
      {
        reference: payment.reference ?? '',
        providerReference: payment.provider_reference,
        amount,
        currency: payment.currency,
        payload: payment.provider_payload,
      },
      await this.methods.contextFor(method),
    );
  }
}
