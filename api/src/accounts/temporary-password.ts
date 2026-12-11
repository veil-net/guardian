import { randomInt } from 'node:crypto';

/**
 * A temporary password for an account guardian creates or resets.
 *
 * **Never stored and never logged.** It is answered once, to the admin who
 * asked, to be handed over; Keycloak makes the person choose their own at the
 * first sign-in (the password is set `temporary`) and set up a one-time code.
 *
 * Twenty characters with one of each class placed deliberately and the rest
 * drawn from all of them, so it satisfies every profile's policy -- a minimum
 * of 15, upper, lower, digit and special, not the username -- every time
 * rather than nearly every time. Characters that read alike (0/O, 1/l/I) are
 * left out: it is read off a screen and typed.
 */
export function temporaryPassword(length = LENGTH): string {
  const chars = CLASSES.map(pick);
  while (chars.length < length) chars.push(pick(ALL));

  // Fisher-Yates, so the deliberate four are not always the first four.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const LENGTH = 20;

const CLASSES = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnopqrstuvwxyz',
  '23456789',
  '!@#$%^&*-_=+',
];

const ALL = CLASSES.join('');

const pick = (set: string): string => set[randomInt(set.length)];
