import { test } from "node:test";
import assert from "node:assert/strict";
import { sportsAudience } from "../frontend/src/features/academic/sportsClasses.js";
import { sportsCourseKind } from "../frontend/src/features/academic/sportsGuide.js";

// First section of each course, in catalog order.
const courses = [
  [3423, "001"], [3425, "003"], [3453, "004"], [3456, "005"], [3458, "006"], [3473, "007"],
  [3499, "008"], [3503, "009"], [3512, "011"], [3515, "014"], [3517, "015"], [3528, "016"],
  [3530, "020"], [3536, "021"], [3539, "022"], [3549, "023"], [3550, "024"], [3566, "025"],
  [3568, "027"], [3570, "029"], [3579, "032"], [3580, "033"], [3586, "034"], [3587, "036"],
  [3607, "038"], [3617, "039"], [3619, "040"], [3624, "041"], [3628, "042"], [3630, "043"],
  [3651, "044"], [3653, "045"], [3655, "047"], [3656, "049"], [3659, "050"], [3660, "053"],
];

// Printed page, first and last section, men-only sections, women-only sections.
const pages = [
  [294, 3423, 3455, "", ""],
  [295, 3456, 3490, "", "03473 03474 03475 03476 03477 03478 03480 03481 03482 03483 03484 03488 03489 03490"],
  [296, 3491, 3525, "03517 03518 03519 03520 03521 03522 03523 03524 03525", "03491 03492 03493 03494 03495 03496 03497 03498 03503 03504 03505 03506 03507 03508 03509 03510 03511 03512 03513 03514 03515 03516"],
  [297, 3526, 3560, "03526 03527 03528 03529 03558 03559 03560", "03530 03531 03532 03533 03534 03535 03552"],
  [298, 3561, 3595, "03561 03584", "03562 03563 03564 03568 03569 03570 03571 03572 03573 03574 03575 03576 03577 03578 03580 03581 03582 03583 03585"],
  [299, 3596, 3629, "03607 03612 03614 03615 03616 03627", "03608 03609 03610 03611 03619 03620 03621 03622 03623 03624 03625 03626 03628 03629"],
  [300, 3630, 3661, "03653 03654", "03630 03643 03646 03647 03660 03661"],
];

test("every 2026–27 spring sports section matches its catalog course and audience", () => {
  const counts = { 男: 0, 女: 0, 不限: 0 };
  const codes = courses.map(([, suffix]) => "000000X111D" + suffix);
  assert.equal(new Set(codes).size, 36);
  for (const code of codes) assert.equal(sportsCourseKind(code), "sports");
  for (const [page, first, last, men, women] of pages) {
    const male = new Set(men.split(" "));
    const female = new Set(women.split(" "));
    for (let n = first; n <= last; n++) {
      const no = String(n).padStart(5, "0");
      const code = codes[courses.findLastIndex(([start]) => start <= n)];
      const expected = male.has(no) ? "男" : female.has(no) ? "女" : "不限";
      const result = sportsAudience(code, no);
      assert.equal(result, expected, `p.${page} ${code} ${no}`);
      counts[result]++;
      for (const other of codes) {
        if (other !== code) assert.equal(sportsAudience(other, no), "", `${other} ${no}`);
      }
    }
  }
  assert.deepEqual(counts, { 男: 26, 女: 82, 不限: 131 });
});

test("a course shared by three audiences never inherits another section's rule", () => {
  const code = "000000X111D024";
  assert.equal(sportsAudience(code, "03550"), "不限");
  assert.equal(sportsAudience(code, "03552"), "女");
  assert.equal(sportsAudience(code, "03558"), "男");
});

test("missing, partial, unrelated and mismatched identifiers leave the audience unknown", () => {
  const code = "000000X111D024";
  for (const invalid of ["", null, undefined, 3558, "3558", "03558 ", "03558-1", "03422", "03662",
    "000000X111D024-03558", "constructor", ["03558"]]) {
    assert.equal(sportsAudience(code, invalid), "");
  }
  for (const invalid of ["", null, undefined, "D024", "000000X111D025", "000000X121C175", [code]]) {
    assert.equal(sportsAudience(invalid, "03558"), "");
  }
});
