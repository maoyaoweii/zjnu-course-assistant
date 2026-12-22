import { test } from "node:test";
import assert from "node:assert/strict";
import { coreCourseKind } from "../frontend/src/features/academic/coreGuide.js";
import { sportsCourseKind, sportsCourseTitle } from "../frontend/src/features/academic/sportsGuide.js";

test("spring core courses are identified by the published codes, including art-related titles", () => {
  for (const suffix of ["002", "009", "013", "014", "015", "016", "018", "019", "020", "021", "022", "023", "024"]) {
    assert.equal(coreCourseKind("000000X121A" + suffix), "core", suffix);
  }
  // 书法鉴赏与实践、影视鉴赏、建筑艺术赏析 are 艺术素养. None belong to 通识核心课.
  for (const code of ["000000X121C105", "000000X121A117", "000000X121A126",
    "000000E121B001", "000000X121A017", "000000X121A025", "000000X111D001"]) {
    assert.equal(coreCourseKind(code), "", code);
  }
});

test("sports guide preserves distinct levels and names without inferring an unlisted level", () => {
  for (const [suffix, name] of [
    ["001", "定向运动"], ["015", "篮球（初级）"], ["016", "篮球（中级）"],
    ["029", "趣味篮球"], ["041", "游泳"], ["047", "游泳（中级）"],
    ["006", "健美"], ["050", "健美（中级）"], ["053", "爵士舞（初级）"],
  ]) {
    const code = "000000X111D" + suffix;
    assert.equal(sportsCourseKind(code), "sports");
    assert.equal(sportsCourseTitle(code), "大学体育—" + name);
  }
  for (const code of ["000000X111D002", "000000X111D052", "000000X110D00", "000000X121A019"]) {
    assert.equal(sportsCourseKind(code), "");
    assert.equal(sportsCourseTitle(code), "");
  }
});

test("unknown identifiers, section numbers, and titles cannot trigger either guide", () => {
  for (const code of [undefined, null, "", 24, "00012", "03423", "中国名画鉴赏", "大学体育—定向运动",
    "000000X121A024-00012", "000000X111D001-03423", "000000x121a024", "constructor"]) {
    assert.equal(coreCourseKind(code), "");
    assert.equal(sportsCourseKind(code), "");
    assert.equal(sportsCourseTitle(code), "");
  }
});
