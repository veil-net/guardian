/**
 * A fixture's refusal, as the API's would arrive: its status, its message and,
 * beside them, what else its body says (an OAuth error's name). Every fixture
 * area throws it. The fixture backend answers it as `{ ...body, message }`
 * when it has a body, as Nest does for an exception given an object, and as
 * `{ statusCode, message }` otherwise, close to Nest's for a message alone.
 */
export class FixtureRefusal extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body?: Record<string, unknown>
  ) {
    super(message)
  }
}

/** An answer with no body: a 204, which the fixture backend tells apart from "no such route". */
export const NO_CONTENT = Symbol("no content")

/** Type guard for plain JSON objects in fixture handlers. */
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)
