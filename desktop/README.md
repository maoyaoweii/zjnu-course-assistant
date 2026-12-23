# 浙师大综合教务助手 2.6.0 · Windows 桌面版

双击 `浙师大综合教务助手-2.6.0.exe` 即可运行。适用环境为 Windows 10 或 11 x64，需安装 .NET Framework 4.8 和 Microsoft Edge WebView2 运行时。程序自带 Python 和前端资源，无须另装 Python、Bun 或手动启动网页服务。此工具由第三方开发，成绩、课表、考试及选退课结果以校方系统为准。

## 使用与退出

- 在「选课手册」查看学校公布的手册。第一次获取需要联网，之后可以离线阅读已缓存的版本。下载 PDF 时，选择保存位置即可。
- 默认手册缓存目录为 %LOCALAPPDATA%\ZJNUAssistant\handbooks，独立于窗口的临时目录。关闭窗口后仍保留公开手册缓存。

- 窗口按显示器缩放比例和工作区大小调整。小屏幕下会自动最大化。按 `Ctrl` 并滚动鼠标滚轮可调节页面大小，`Ctrl + 0` 可还原。
- 导出时，在 Windows 保存对话框中选择文件位置。成绩和课表等文件可能含个人信息，请妥善保管。关闭程序不会删除你已保存的导出文件。
- 窗口关闭时会检查本机任务。若任务正在等待或运行、服务忙碌、导出尚未结束或无法确认任务状态，程序会询问是否退出。选择“否”可留在当前窗口。需要继续执行任务时，请最小化窗口并保持电脑唤醒。
- 确认退出会停止本机任务，已提交给学校的操作不会因此撤销。若提交期间退出，请再次登录并核对结果，避免重复操作。程序被强制结束或系统关机时可能无法提醒。

每个窗口使用独立的 WebView2 隐私配置和随机端口，仅监听本机回环地址。桌面窗口只加载本次启动的本地页面，登录和教务查询由本机服务处理。关闭窗口后，启动器会清理本次服务和临时目录。若提示清理失败，请在应用完全退出后按提示处理。下次打开需重新登录。勿将临时目录或导出文件作为分发包。

### 智能补选

可指定允许的上课日和优先星期，自动匹配或手动勾选教学班。满班可勾选等待，仅会补选确认范围内的班。保持助手开启，不要同时启动其他选课程序。

某个大类读取失败时，可以先查看其他大类已经核对完成的课程和教学班。未查完的部分仍需重试，请勿把未读到的课程当作已满班或没有开课。

### 智能补选性能

组合搜索优先使用随包提供的 Rust WebAssembly 模块。WebView2 无法加载时会自动使用 JavaScript。课程列表和教学班仍由教务系统在线提供，网络或教务系统繁忙会影响查询速度。

## 重新构建

在仓库根目录运行以下命令。构建机需有 x64 CPython 3.14、uv、Node.js 24、Bun、Windows 自带的 .NET Framework C# 编译器和 curl.exe。已有生产静态文件和同步好的 `.venv` 时，可直接运行最后一行。

```powershell
uv sync --frozen --python .runtime\python.exe
bun install --frozen-lockfile
bun run build
uv run --offline --no-sync python -I -X utf8 -B desktop\build.py
```

仓库包含已编译的 `frontend/src/features/smart/planner.wasm`，无须额外安装 Rust。如需修改组合搜索算法，请先按 [Rust 构建说明](../rust/README.md) 更新模块，再执行 `bun run build`。打包脚本会核对前端产物中的模块是否与源码目录内的文件一致。

默认读取仓库的 `.runtime`、`.venv\Lib\site-packages` 和 `jwxt\web\static`。可用 `--runtime` 指定完整的 Windows x64 Python 3.14 安装目录，用 `--node-modules` 指定前端依赖目录。构建工具首次从 NuGet 下载固定版本的 WebView2 SDK 并校验 SHA-256，后续复用 `..\work\desktop\webview2.nupkg`。

构建脚本会核对应用清单和程序集版本，扫描压缩包内的文件名和个人路径，再运行无界面的本机自检。自检检查 WebView2 运行时、本地首页、WebAssembly 模块的响应类型与文件头、登录状态、关闭检查接口和请求隔离，并确认未登录时成绩、学期课表及考试接口拒绝访问。自检禁止 Python 服务主动联网，不登录学校系统。构建脚本还会检查临时目录是否清理完成。通过后生成 `..\outputs\浙师大综合教务助手-2.6.0.exe`，与旧版程序分开存放。可用 `--work` 和 `--output` 分别更改中间目录与成品目录。

如需对已有 EXE 再次自检，可在 PowerShell 中运行下列命令。退出码为 0 表示通过。

```powershell
$app = Start-Process -FilePath '..\outputs\浙师大综合教务助手-2.6.0.exe' -ArgumentList '--self-test' -WindowStyle Hidden -Wait -PassThru
$app.ExitCode
```

无界面自检不覆盖屏幕缩放、原生保存对话框或退出确认框。发布前可用本地模拟数据检查这些交互，尤其是取消导出、取消退出和跨显示器移动窗口。
