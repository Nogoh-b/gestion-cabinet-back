import { ReferenceDataModule } from '../reference-data/reference-data.module';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Cabinet } from '../cabinet/entities/cabinet.entity';
import { UserSettings } from './entities/user-settings.entity';
import { AppSettingsService } from './services/app-settings.service';
import { UserSettingsService } from './services/user-settings.service';
import { AppSettingsController } from './controllers/app-settings.controller';
import { UserSettingsController } from './controllers/user-settings.controller';
import { EmailsModule } from 'src/core/shared/emails/emails.module';
import { OnboardingChecklistService } from './services/onboarding-checklist.service';
import { OnboardingChecklistController } from './controllers/onboarding-checklist.controller';
import { OnboardingChecklistSubscriber } from './subscribers/onboarding-checklist.subscriber';
import { OnboardingTeamService } from './services/onboarding-team.service';
import { OnboardingTeamController } from './controllers/onboarding-team.controller';

@Module({
  imports: [
    ReferenceDataModule,
    // La configuration cabinet vit désormais dans la table `cabinets`.
    TypeOrmModule.forFeature([Cabinet, UserSettings]),
    EmailsModule,
  ],
  controllers: [AppSettingsController, UserSettingsController, OnboardingChecklistController, OnboardingTeamController],
  providers: [
    AppSettingsService,
    UserSettingsService,
    OnboardingChecklistService,
    OnboardingChecklistSubscriber,
    OnboardingTeamService,
  ],
  exports: [AppSettingsService, UserSettingsService, TypeOrmModule],
})
export class SettingsModule {}
