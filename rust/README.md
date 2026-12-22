# 智能补选组合搜索内核

`planner.rs` 是无第三方依赖的 Rust 源码。仓库附带 `frontend/src/features/smart/planner.wasm`，网页版、Windows WebView2 和 Android WebView 可共用，正常安装和前端构建不需要 Rust。

## 重新构建

以下命令在仓库根目录执行。已使用 Rust 1.100.0、`wasm32-unknown-unknown` 目标验证。已有对应目标时可跳过第一条命令。

```sh
rustup target add wasm32-unknown-unknown
rustc --edition=2021 --crate-type=cdylib --target=wasm32-unknown-unknown -C opt-level=3 -C panic=abort -C lto=fat -C strip=symbols -C overflow-checks=yes rust/planner.rs -o frontend/src/features/smart/planner.wasm
bun run test
bun tests/rust-benchmark.mjs
bun run build
```

Vite 会生成带内容哈希的独立 Wasm 文件，由本机服务提供。桌面版和安卓版需在前端构建后重新打包，确保新文件进入安装包。

## 工作范围

- JavaScript 解析课程、时间和学分，排除已选、满班、时间不符等情况，并按选课策略产生三份初始组合。
- 对有 6 到 200 门符合条件的课程且门数上限大于 1 的任务，Rust 优先执行有界深度优先搜索。每次搜索最多消耗 80,000 个工作单位。进入搜索节点和检查每个候选班各消耗一个单位。超出上限时保留已找到的最好组合并标记为近似结果。
- 组合依次比较门数、覆盖的缺口学分、课程优先级、教师偏好、剩余名额。评分相同就保留先找到的组合。JavaScript 在使用改进组合前重新检查身份、节次、分组和学分限制。
- 模块只接收整数索引和评分数据。课程、教师、账号、密码、网络和提交逻辑都在内核之外。内核没有导入函数。程序加载失败、浏览器不支持、数值无法安全转换或超出容量时，自动沿用原有 JavaScript 算法。
- `plannerKernel.js` 异步预载本地模块。`waitForPlanner()` 默认最多等待 600 毫秒，传入更大值时仍限制为 2 秒。结果中的 `solver` 表示本次实际运行的算法。

## 数据布局和复核

`plannerKernel.js` 将按百万分之一学分换算后的整数、分组编号、时间和课程标识的稠密编号按固定字段写入 Wasm 内存。缓冲区为 262,144 个 32 位字，最多使用 32,768 个互斥键和 4,096 个分组。开头 8 个字存放课程数、门数上限、学分预算和五项初始评分。随后是课程块偏移表、各块最低学分及候选班数据。搜索结果以首部索引列表返回，状态字的第 16 位标识工作上限是否耗尽。

`tests/rust-planner.test.mjs` 对照两套算法的入选对象、顺序、跳过理由和近似标记，含 52 组固定或可复现的随机样例及超出范围的回退样例。`tests/rust-benchmark.mjs` 预热 6 次后各测量 25 次，包含前后处理，输出中位数和第 90 百分位。样本使用合成的教学班数据，不访问教务处。耗时只反映本地组合计算，无法据此估计教务服务器、登录或翻页的网络耗时。
