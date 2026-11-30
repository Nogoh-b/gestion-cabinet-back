import { RequestValidationPipe } from './request-validation.pipe';
import { CreateDossierReferralDto } from 'src/modules/referral/dto/create-dossier-referral.dto';
it('debug', async () => {
  try {
    await new RequestValidationPipe().transform({ dossier_id: 20, referrer_id: 3, referral_date: '2026-11-08' }, { type: 'body', metatype: CreateDossierReferralDto });
  } catch (e: any) { console.log(JSON.stringify(e.getResponse())); }
});
