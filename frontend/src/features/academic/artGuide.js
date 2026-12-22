// Course ownership in the ZJNU 2026–2027 spring catalog, pages 301–318.
// https://jwc.zjnu.edu.cn/2026/1211/c4294a595981/page.htm
const listed = new Set((
  "A103 A104 A105 A106 A108 A110 A111 A112 A114 A116 A117 A118 A119 A120 A121 A122 A123 A124 A126 " +
  "C085 C086 C101 C104 C105 C106 C109 C110 C111 C113 C114 C115 C116 C117 C118 C119 C121 C123 C124 " +
  "C125 C126 C127 C128 C130 C131 C132 C133 C134 C136 C178 C179"
).split(" ").map(suffix => "000000X121" + suffix));

export function artCourseKind(code, name) {
  const appreciation = /鉴赏|欣赏|赏析/.test(name);
  if (listed.has(code)) return appreciation ? "appreciation" : "other";
  if (code === "000000X121A019" || code === "000000X121A163") return "unrelated";
  return appreciation ? "unknown" : "unrelated";
}
