import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ajoute la passerelle BisoPay (agrégateur Mobile Money, Carte, PayPal, Virement)
 * dans `platform_payment_methods`. Idempotent ; aucune clé secrète en clair.
 */
export class AddBisoPayPaymentMethod1795650000000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `INSERT IGNORE INTO platform_payment_methods
         (code, label, kind, provider, mode, is_active, public_config, currencies, sort_order)
       VALUES (?, ?, 'gateway', 'bisopay', 'sandbox', 0, ?, ?, 5)`,
      [
        'bisopay',
        'BisoPay (Mobile Money, Carte, PayPal)',
        JSON.stringify({ default_country: 'CM' }),
        JSON.stringify(['XAF', 'XOF']),
      ],
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DELETE FROM platform_payment_methods WHERE code = 'bisopay'`);
  }
}
