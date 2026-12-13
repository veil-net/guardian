import request from 'supertest';

import type { Deployment } from './deployment';
import type { Keycloak, Who } from './keycloak';

/** An answer's body, as the shape the case reads it in. */
export const body = <T>(response: request.Response): T => response.body as T;

/** The deployed API, with the token of whoever is calling. */
export function caller(deployment: Deployment, keycloak: Keycloak, who: Who) {
  const bearer = keycloak.tokens[who];
  const agent = request(deployment.apiUrl);
  const call =
    (method: 'get' | 'post' | 'put' | 'patch' | 'delete') => (url: string) =>
      agent[method](url).set('Authorization', `Bearer ${bearer}`);

  return {
    get: call('get'),
    post: call('post'),
    put: call('put'),
    patch: call('patch'),
    delete: call('delete'),
  };
}
