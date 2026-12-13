/**
 * A fixture's refusal, as the API's would arrive: its status, its message and,
 * beside them, what else its body says (an OAuth error's name). The fixture
 * backend answers it as `{ ...body, message }`, which is the body Nest sends
 * for an exception given an object, and close to the one it sends for a
 * message alone.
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
