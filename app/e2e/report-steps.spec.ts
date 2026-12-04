import { expect, test } from "@playwright/test"

import { stepList, stepsFirst, stepWords } from "@/components/console/discover/report/steps"

// Words, not a screen: one project reads them.
test.skip(({ isMobile }) => isMobile, "the same words on every screen")

const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `S-${String(from + i).padStart(2, "0")}`)

test("a finding's steps: three or more in a row are one range, and where any is, the count comes first", () => {
  expect(stepList([])).toEqual({ count: 0, ranges: "" })
  expect(stepList(["S-04"])).toEqual({ count: 1, ranges: "S-04" })
  expect(stepList(["S-03", "S-04"])).toEqual({ count: 2, ranges: "S-03, S-04" })
  expect(stepList(["S-02", "S-10", "S-13"])).toEqual({ count: 3, ranges: "S-02, S-10, S-13" })
  expect(stepList(ids(29, 454))).toEqual({ count: 426, ranges: "S-29 to S-454", shortened: true })
  expect(stepList([...ids(1, 3), ...ids(29, 454)])).toEqual({ count: 429, ranges: "S-01 to S-03, S-29 to S-454", shortened: true })
  // Steps that alternate with another finding's: five ranges or ids, then how many more, which the roadmap names.
  const odd = Array.from({ length: 40 }, (_, i) => `S-${String(2 * i + 1).padStart(2, "0")}`)
  expect(stepList(odd)).toEqual({ count: 40, ranges: "S-01, S-03, S-05, S-07, S-09 and 35 more in section 5", shortened: true })
  expect(stepList([...ids(1, 3), "S-07", "S-09", ...ids(11, 40), "S-44", ...ids(50, 230), "S-240"])).toEqual({
    count: 218,
    ranges: "S-01 to S-03, S-07, S-09, S-11 to S-40, S-44 and 182 more in section 5",
    shortened: true,
  })
  // Shortened by the cap alone, the count still comes first, in the summary and the recommendation.
  expect(stepWords(odd)).toBe("40 steps: S-01, S-03, S-05, S-07, S-09 and 35 more in section 5")
  expect(stepsFirst(odd)).toBe("40 steps (S-01, S-03, S-05, S-07, S-09 and 35 more in section 5): ")
  expect(stepWords(["S-02", "S-10"])).toBe("S-02, S-10")
  expect(stepsFirst(["S-02", "S-10"])).toBe("S-02, S-10: ")
  expect(stepsFirst([])).toBe("")
  // One part over five is said, not counted: it is no longer than its count.
  expect(stepList(["S-01", "S-03", "S-05", "S-07", "S-09", "S-11"])).toEqual({ count: 6, ranges: "S-01, S-03, S-05, S-07, S-09, S-11" })
  expect(stepList(["S-01", "S-03", "S-05", "S-07", "S-09", ...ids(100, 399)])).toEqual({
    count: 305,
    ranges: "S-01, S-03, S-05, S-07, S-09, S-100 to S-399",
    shortened: true,
  })
  // Five exactly is the whole list.
  expect(stepList(["S-01", "S-03", "S-05", "S-07", "S-09"])).toEqual({ count: 5, ranges: "S-01, S-03, S-05, S-07, S-09" })
  // A run across the width of the number is still a run; one left over beside a range stays itself.
  expect(stepList([...ids(98, 101), "S-103"])).toEqual({ count: 5, ranges: "S-98 to S-101, S-103", shortened: true })
})
