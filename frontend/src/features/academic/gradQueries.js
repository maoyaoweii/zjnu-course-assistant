// 毕业条件 · 查询与登录入口（据学校公开文件整理：2026-12-24）。
// 仅放官方入口地址与登录提示，不在本页代替登录。
export const gradQueries = [
  {
    key: "tice",
    title: "体测成绩",
    rule: "毕业综合体测成绩 ≥ 50 分（毕业当年学年总分×50% + 其他学年平均×50%）；四年制需 4 次体测成绩。",
    items: [
      { label: "浙师大体测系统", url: "http://10.1.68.14/", login: "需校园网或浙师 VPN，请按学校提示登录学生端。", note: "SPORTOA 智慧体育管理平台" },
    ],
    sources: [
      { label: "2026 年体测通知", url: "https://tiwei.zjnu.edu.cn/2026/0422/c2638a552318/page.htm" },
      { label: "浙师大体测 100 问", url: "https://tiwei.zjnu.edu.cn/2023/1026/c2638a450400/page.htm" },
    ],
  },
  {
    key: "xinli",
    title: "心理必修课《大学生心理调适与发展》",
    rule: "2022 级起 2 学分 46 学时：心理（一）1.5 学分 28 学时（线上 13 + 线下 15）；心理（二）0.5 实践学分 18 学时，需 6 个学期内完成 6 个「积极品质行为训练活动」。",
    items: [
      { label: "新教务系统 · 成绩 / 学业情况", url: "https://jwxt.zjnu.edu.cn", login: "请使用本人教务账号登录。", note: "查最终成绩与学分是否拿到" },
      { label: "超星学习通 · 课程门户", url: "https://mooc1.chaoxing.com/course-ans/courseportal/228261821.html", login: "学习通账号登录。", note: "查心理（一）线上微课进度（外网可能跳错误页，需登录/校内）" },
      { label: "浙师米兰花（微信公众号）", url: "", login: "公众号菜单或企业微信 → 浙师微应用门户搜「心理活动」。", note: "查心理（二）6 个活动完成了几个" },
    ],
    sources: [
      { label: "教务处选课说明（PDF）", url: "https://jwc.zjnu.edu.cn/_upload/article/files/ea/99/fa29dd4f4521af1ac99a8d81a0d1/7c8b4a14-6717-4594-8550-e6f58daa1bd4.pdf" },
      { label: "浙师大官方报道", url: "https://news.zjnu.edu.cn/ddh/2024/0412/c18093a464453/page.htm" },
    ],
  },
  {
    key: "lecture",
    title: "讲座章",
    rule: "校级文件没有全校统一的本科讲座章个数硬规定（研究生才要求 ≥10 场）；本科看物电学院 2024 级培养方案 / 实践课 / 综测要求。",
    items: [
      { label: "新教务系统 · 学业情况 / 教学执行计划", url: "https://jwxt.zjnu.edu.cn", login: "请使用本人教务账号登录。", note: "核对本专业毕业条件" },
      { label: "浙师微应用门户（企业微信）", url: "", login: "企业微信 → 浙师微应用门户 / 综合查询门户搜「第二课堂 / 讲座」。", note: "看是否有线上记录" },
      { label: "学院学工办 / 辅导员", url: "", login: "", note: "没有线上查询时，按纸质讲座卡或学院每学期公示统计表核对" },
    ],
    sources: [
      { label: "2027 年本科毕业审核通知", url: "https://jwc.zjnu.edu.cn/2026/1124/c4331a594574/page.htm" },
      { label: "浙师微应用门户上线通知", url: "https://info.zjnu.edu.cn/2021/0915/c3250a368072/page.htm" },
    ],
  },
];
