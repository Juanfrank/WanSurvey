import { useQuery } from '@tanstack/react-query';
import { api, type AuthMethods } from './api.js';

/** What the sign-in page offers and the installation's mode (`GET /auth/methods`), read once. */
export function useAuthMethods() {
  return useQuery({
    queryKey: ['auth-methods'],
    queryFn: () => api<AuthMethods>('/auth/methods'),
    staleTime: Infinity,
    retry: 1,
  });
}

/**
 * Whether sign-in with e-mail and password is on (LOCAL_LOGIN_ENABLED=true with
 * NODE_ENV=development). It is off unless the server says it is on: until the answer comes (or
 * if it cannot be read), nothing about passwords or the app's two-step verification is shown.
 */
export function usePasswordLogin(): boolean {
  return useAuthMethods().data?.password === true;
}
