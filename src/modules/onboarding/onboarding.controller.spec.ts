import { describe, expect, it, jest } from '@jest/globals';
import { Response } from 'express';
import {
  ACCESS_COOKIE,
  REFRESH_COOKIE,
} from 'src/core/auth/session-cookie.util';
import { OnboardingController } from './onboarding.controller';

describe('OnboardingController.register', () => {
  it('pose les cookies HttpOnly et conserve access_token dans le corps sans exposer refresh_token', async () => {
    const registration = {
      success: true,
      requires_payment: true,
      cabinet: {
        id: 10,
        code: 'wf2dlv5d',
        name: 'dupont',
        status: 'suspended',
        routing_mode: 'path',
      },
      user: {
        id: 16,
        email: 'admin@cabinet.test',
        first_name: 'Jean',
        last_name: 'Dupont',
      },
      access_token: 'jwt-access-token',
      refresh_token: 'jwt-refresh-token',
      tenant_url: 'https://app.test/t/wf2dlv5d',
    };

    const service = {
      register: jest.fn(async () => registration),
    };
    const response = {
      cookie: jest.fn(),
    } as unknown as Response;

    const controller = new OnboardingController(service as any);
    const body = await controller.register(
      {
        cabinet_name: 'dupont',
        first_name: 'Jean',
        last_name: 'Dupont',
        email: 'admin@cabinet.test',
        password: 'Password123!',
      },
      response,
    );

    expect(response.cookie).toHaveBeenCalledWith(
      ACCESS_COOKIE,
      'jwt-access-token',
      expect.objectContaining({ httpOnly: true }),
    );
    expect(response.cookie).toHaveBeenCalledWith(
      REFRESH_COOKIE,
      'jwt-refresh-token',
      expect.objectContaining({ httpOnly: true }),
    );
    expect(body).toEqual({
      success: true,
      requires_payment: true,
      cabinet: registration.cabinet,
      user: registration.user,
      access_token: 'jwt-access-token',
      tenant_url: registration.tenant_url,
    });
    expect(body).not.toHaveProperty('refresh_token');
  });
});
