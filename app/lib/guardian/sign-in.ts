/**
 * Why a sign-in came back, as the callback names it and the sign-in page says
 * it. A code in the URL rather than text: the page says only these sentences,
 * so a link cannot put words of its own on the genuine sign-in page.
 */
export const SIGN_IN_ERRORS = {
  refused: "Keycloak did not sign you in. Try again.",
  elsewhere: "The sign-in did not start in this browser. Try again.",
  expired: "The sign-in took too long. Try again.",
  failed: "The sign-in could not be completed. Try again; if it keeps failing, the console's log says why.",
} as const

export type SignInError = keyof typeof SIGN_IN_ERRORS

/** The sentence for a code from the URL, or none for anything else. */
export const signInError = (code: string | undefined): string | undefined =>
  code && Object.hasOwn(SIGN_IN_ERRORS, code) ? SIGN_IN_ERRORS[code as SignInError] : undefined
