import test from "node:test";
import assert from "node:assert/strict";
import { artCourseKind } from "../frontend/src/features/academic/artGuide.js";

test("art electives follow the handbook rather than a matching title", () => {
  assert.equal(artCourseKind("000000X121A117","影视鉴赏"), "appreciation");
  assert.equal(artCourseKind("000000X121A104","电影艺术欣赏"), "appreciation");
  assert.equal(artCourseKind("000000X121C109","二维动画赏析与实践"), "appreciation");
  assert.equal(artCourseKind("000000X121C126","舞蹈鉴赏"), "appreciation");
  assert.equal(artCourseKind("000000X121C085","皮艺入门与创作"), "other");
  assert.equal(artCourseKind("000000X121A019","中国名画鉴赏"), "unrelated");
  assert.equal(artCourseKind("000000X121A163","中国古代青铜器鉴赏"), "unrelated");
  assert.equal(artCourseKind("000000X121C143","社交礼仪实训"), "unrelated");
  assert.equal(artCourseKind("new-series","戏剧鉴赏"), "unknown");
});
