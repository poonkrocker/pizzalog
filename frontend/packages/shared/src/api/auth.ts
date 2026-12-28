import type { ApiClient } from './client';
import type { User } from '../types';

export function authApi(client: ApiClient) {
  return {
    login: (email: string, password: string, app?: string) =>
      client.post<{ token: string; user: User }>('/auth/login', {
        email,
        username: email,
        password,
        ...(app ? { app } : {}),
      }),
    me: () => client.get<{ user: User }>('/auth/me'),
    changePassword: (current_password: string, new_password: string) =>
      client.post<{ changed: boolean; message: string }>('/auth/change-password', {
        current_password,
        new_password,
      }),
    operators: () =>
      client.get<{
        operators: Array<{
          id: number;
          name: string;
          username: string | null;
          role: string;
          has_pin: boolean;
        }>;
      }>('/auth/operators'),
    setPin: (pin: string | null, user_id?: number) =>
      client.post<{ has_pin: boolean }>('/auth/set-pin', {
        pin,
        ...(user_id ? { user_id } : {}),
      }),
    pinLogin: (user_id: number, pin: string) =>
      client.post<{ token: string; user: User }>('/auth/pin-login', { user_id, pin }),
    verifySupervisorPin: (pin: string) =>
      client.post<{ authorized: boolean; supervisor: { id: number; name: string; role: string } }>(
        '/auth/verify-supervisor-pin',
        { pin },
      ),
  };
}
