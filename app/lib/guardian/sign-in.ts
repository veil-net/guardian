/**
 * Why a sign-in came back, as the callback names it and the sign-in page says
 * it. A code in the URL rather than text: the page says only these sentences,
 * so a link cannot put words of its own on the genuine sign-in page.
 */
export const SIGN_IN_ERRORS = {
  refused: "Keycloak refused the sign-in. Try again.",
  elsewhere: "The sign-in was not started in this browser. Try again.",
  expired: "The sign-in timed out. Try again.",
  failed: "The sign-in could not be completed. Try again; if the problem persists, check the console server log.",
} as const

export type SignInError = keyof typeof SIGN_IN_ERRORS

/** The sentence for a code from the URL, or none for anything else. */
export const signInError = (code: string | undefined): string | undefined =>
  code && Object.hasOwn(SIGN_IN_ERRORS, code) ? SIGN_IN_ERRORS[code as SignInError] : undefined
