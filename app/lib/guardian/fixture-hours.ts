import { p2 } from "./format"

/**
 * The dashboard's renewals by hour with fixtures: the design's counts, which
 * the fixture record is too sparse to produce. The last 24 hours, oldest
 * first, from 06:00.
 *
 * A module of its own because the browser reads it, and the fixture fleet in
 * `fixtures.ts` stays on the server.
 */
const RENEWED = [9, 7, 6, 5, 6, 8, 12, 16, 19, 21, 18, 17, 15, 16, 18, 20, 17, 14, 12, 11, 10, 9, 8, 7]
const REFUSED = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 1]

export const FIXTURE_HOURS = RENEWED.map((renewed, i) => ({ hour: `${p2((6 + i) % 24)}:00`, renewed, refused: REFUSED[i] }))
