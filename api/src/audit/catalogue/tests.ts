import type { AuditTest } from './types';

/**
 * The checks guardian runs on its own records, each a statement that should
 * hold. They are run by the tests service; here they are named so the
 * catalogue can say which bears on what.
 */
export const AUDIT_TESTS: AuditTest[] = [
  {
    id: 'no-weak-transport',
    title: 'No connection uses a NULL cipher or TLS older than 1.2',
    area: 'discover',
  },
  {
    id: 'endpoints-hold-pqc',
    title: 'Watched TLS endpoints use post-quantum key exchange',
    area: 'discover',
  },
  {
    id: 'no-expired-machine-credential',
    title: 'No commissioned computer runs on an expired credential',
    area: 'protect',
  },
  {
    id: 'no-refused-renewals',
    title: 'No renewal refused in the last 24 hours',
    area: 'protect',
  },
  {
    id: 'named-commissioner',
    title: 'Every node was commissioned by a named person',
    area: 'protect',
  },
  {
    id: 'revoked-refused',
    title: 'Revoked nodes are refused at renewal',
    area: 'protect',
  },
  {
    id: 'blocks-have-reasons',
    title: 'Every block in force has a reason',
    area: 'protect',
  },
  {
    id: 'everyone-has-an-authenticator',
    title: 'Everyone who can sign in has an authenticator',
    area: 'manage',
  },
  {
    id: 'certificates-on-quantum-safe-keys',
    title: 'Certificates are issued on quantum-safe keys',
    area: 'manage',
  },
  {
    id: 'fewest-admins',
    title: 'Admin accounts are kept to a minimum',
    area: 'manage',
  },
  {
    id: 'no-self-change',
    title: 'No one changes their own access',
    area: 'manage',
  },
  {
    id: 'changes-settled',
    title: 'Every access change was confirmed by Keycloak',
    area: 'manage',
  },
  {
    id: 'changes-by-admins',
    title: 'Every access change was made by an admin',
    area: 'manage',
  },
  {
    id: 'revocation-lists-current',
    title: 'Revocation lists are current',
    area: 'manage',
  },
  {
    id: 'no-expired-certificate',
    title: 'No expired certificate is still in service',
    area: 'manage',
  },
  {
    id: 'authorities-sign-with-ml-dsa',
    title: 'Every certificate authority signs with ML-DSA',
    area: 'manage',
  },
];
