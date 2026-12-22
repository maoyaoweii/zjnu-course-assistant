# 浙师大选课助手（浙师大综合教务助手）

**v2.3** · 非官方教务客户端。免登录查阅选课手册，登录后可看本周课表、核对学分、筛选待修课程。

| 下载 | 适用环境 |
| --- | --- |
| [Windows 桌面版 · EXE](https://github.com/maoyaoweii/zjnu-course-assistant/releases/download/v2.3.0/ZJNU-Assistant-2.3.exe) | Windows 10 / 11 x64，双击运行 |
| [Android 手机版 · APK](https://github.com/maoyaoweii/zjnu-course-assistant/releases/download/v2.3.0/ZJNU-Assistant-2.3.apk) | 64 位 Android 7.0 及以上，含兼容 APK 的华为设备 |
| [源码包 · ZIP](https://github.com/maoyaoweii/zjnu-course-assistant/releases/download/v2.3.0/ZJNU-Assistant-2.3-Source.zip) | 本机运行网页版或自行构建 |

[本地版使用指南](本地版说明.md) · [Windows 版说明](desktop/README.md) · [Android 版说明](mobile/android/README.md) · [版本发布页](https://github.com/maoyaoweii/zjnu-course-assistant/releases/tag/v2.3.0)

## v2.3 新增选课手册

打开应用即可自动获取[浙江师范大学教务处](https://jwc.zjnu.edu.cn/xkgl/list.htm)公开的最新选课手册 PDF，无须登录。手册目录默认缓存 6 小时，历史 PDF 在选中对应学期时按需下载。

- **选课前**打开「选课手册」，按课名、课号或关键词全文搜索，查看开课要求和限制。
- **离线时**可以阅读已缓存的手册。需要长期保留，可将 PDF 另存到自己选择的位置。
- **换学期时**请重新核对校方通知。获取新版手册不会自动更新智能补选的课程分类规则。

手册只用于查阅，不会锁定名额或提交选课。实际可选范围、余量和筛选结果由学校决定，定时或批量提交均不保证选课成功。

## 登录后能做什么

| 要办的事 | 打开 |
| --- | --- |
| 查看本周安排、切换教学周、查考试 | 课表与考试 |
| 核对已获学分、在修和本轮已选，检查尚未达标的分项 | 总览、学业情况 |
| 查找还需修读的专业选修、必修、艺术素养、体育课和核心通识 | 智能补选 → 按培养方案 |
| 按教师、星期和节次筛选，预览无已知冲突且有余量的教学班 | 智能补选 |
| 查询教学班、管理选课任务、核对选退课结果 | 选课中心、本轮已选 |
| 查成绩、看绩点和导出明细 | 成绩查询 |

仅在学校允许的范围内使用选退课功能。筛选和预览不会提交。确认自动补选后，助手可能继续提交后来满足条件的教学班。运行任务时请保持应用开启、设备唤醒、网络和教务会话有效。停止任务无法撤销已提交的操作。如结果不明，先到[教务系统](https://jwxt.zjnu.edu.cn)复查。

## 本地运行与隐私

桌面版和手机版自带运行环境，无需另装 Python，手机可独立使用。教务服务运行在本机，登录和查询需要连接学校系统。请勿公开本机服务、会话信息、日志或含个人信息的导出文件。退出登录后仍可保留公开手册的缓存和自行保存的文件。

本项目基于 [fangtimmy/zhengfang-course-selector](https://github.com/fangtimmy/zhengfang-course-selector/tree/e1c1910c35df70156a173f3ee8388771f720dc48) 适配浙江师范大学的正方教务系统。感谢上游作者和贡献者。选课手册由学校发布，计划要求、学分认定及选退课结果请以学校和学院审核为准。

## 免责声明

本项目仅供学习、研究与技术交流使用，主要用于演示网络请求、流程自动化、界面交互等相关技术。项目开发者不鼓励、不支持任何违反学校规章制度、平台服务协议或相关法律法规的行为。

本项目为第三方非官方工具，与“正方软件股份有限公司”、相关高校、教务管理部门及其所属单位不存在任何隶属、合作、授权、认可或其他关联关系。本项目中如涉及任何学校名称、系统名称、平台名称，仅用于说明适配对象或技术研究场景，不代表获得相关权利人的许可、认证或支持。

使用者在使用本项目之前，应自行确认其使用行为符合所在学校、教务系统及相关平台的管理规定、使用协议及适用法律。因使用本项目所产生的一切后果，包括但不限于账号异常、访问受限、数据丢失、选课失败、学业影响、纪律处分或其他直接、间接损失，均由使用者本人承担，与本项目开发者无关。

本项目不保证功能的持续可用性、稳定性、准确性、完整性、时效性或适用于任何特定场景。由于教务系统接口、认证方式、访问策略、验证码机制、频率限制及校方政策可能随时调整，项目可能出现失效、异常或无法达到预期效果的情况，开发者对此不承担责任。

未经相关方明确授权，请勿将本项目用于批量请求、绕过系统限制、干扰平台正常运行、破坏公平选课秩序或其他不当用途。任何基于本项目进行的二次开发、部署、传播或商业化使用，其风险与责任均由使用者自行承担。

使用本项目即视为你已阅读、理解并同意本免责声明的全部内容。如你不同意，请立即停止使用并删除本项目相关内容。

## 从源码启动

准备 Python 3.14 和 uv。在解压后的仓库根目录运行以下命令。若源码中没有 `jwxt/web/static/index.html`，先按下方开发说明构建前端。

```powershell
uv sync --frozen
uv run python main.py
```

打开[本机页面](http://127.0.0.1:8765/)。查看公开手册无需登录，个人教务功能需登录。请勿将该地址转发到公网。

## 选课任务与表达式

预览和实际任务都使用同一个条件解析器。条件只能读取下表列出的字段，支持括号、`and`、`or`、`not`、比较、`in`、`not in`、数字加减和 `None` 判断。可用字符串、数字、布尔值和列表、元组、集合字面量。函数调用、下标和其他属性均不支持。无效条件会在预览时提示，无法创建任务。

| 符号 | 类别 | 类型 | 说明 | 示例 |
|------|------|------|------|------|
| `course.id` | 课程静态 | string | 课程号 | `course.id == "目标课程号"` |
| `course.name` | 课程静态 | string | 课程名称 | `"Python" in course.name` |
| `course.credit` | 课程静态 | number\|null | 课程学分 | `course.credit and course.credit > 2` |
| `course.categoryId` | 课程静态 | string | 课程所属大类 ID | `course.categoryId == "1"` |
| `class.id` | 教学班静态 | string | 教学班操作 ID | `class.id == "目标教学班 ID"` |
| `class.no` | 教学班静态 | string | 教学班号 | `class.no == "01"` |
| `class.teacher` | 教学班静态 | string | 教师姓名 | `"张" in class.teacher` |
| `class.time` | 教学班静态 | string | 上课时间文本 | `"周三" in class.time` |
| `class.location` | 教学班静态 | string | 上课地点 | `class.location == "25-102"` |
| `class.not_conflicts` | 教学班静态 | boolean | 是否不与当前课表时间冲突 | `class.not_conflicts` |
| `class.selected` | 教学班动态 | number | 已选人数（运行时最新值） | `class.selected < class.capacity` |
| `class.capacity` | 教学班动态 | number | 总容量（运行时最新值） | `class.capacity > 100` |
| `class.has_capacity` | 教学班动态 | boolean | 是否有余量（`capacity > selected`） | `class.has_capacity` |

预览会先用课程、教师、时间等静态条件缩小候选范围。任务运行时只复查预览中匹配的教学班，按最新余量检查条件。课程表、校区、专业限制等信息发生变化时，应重新预览。请尽量限定所需课程，避免无关请求。

```python
class.has_capacity and class.not_conflicts and "深度学习" in course.name
```

确认任务前请逐一核对候选教学班和启停时间。可以设置首次成功后停止。任务在本机服务中运行，等待期间请勿关闭服务。

## 开发与验证

后端使用 Python 标准库 `ThreadingHTTPServer`、`requests` 和 `rsa`。前端使用 React、Vite、Tailwind CSS 和 PDF.js。开发前请安装 Node.js 24 和 Bun，在项目根目录运行以下命令。

```powershell
bun install --frozen-lockfile
bun run build
```

开发时分别在两个终端运行 `uv run python main.py` 和 `bun run dev`，打开[前端开发页](http://127.0.0.1:5173/)。Vite 将 `/api/*` 代理至本机后端。提交改动前可运行以下检查。

```powershell
uv run python -B -m unittest discover -s tests
bun run test
bun run check
```

### 常用接口

| 路径 | 方法 | 说明 |
|------|------|------|
| `/api/handbooks` | GET | 查询公开手册目录，自动缓存最新 PDF |
| `/api/handbooks/pdf?id=…` | GET | 读取目录中指定手册的 PDF |
| `/api/bootstrap` | GET | 获取登录状态、当前学期等信息 |
| `/api/login` | POST | 学号密码登录 |
| `/api/login/cookie` | POST | Cookie 登录 |
| `/api/categories` | GET | 课程分类列表 |
| `/api/courses` | GET | 某分类下的课程列表 |
| `/api/courses/search` | POST | 带筛选条件的课程搜索 |
| `/api/classes` | GET | 某课程的教学班详情 |
| `/api/choose` | POST | 选课 |
| `/api/withdraw` | POST | 退课 |
| `/api/grades` | GET | 成绩明细 |
| `/api/term-timetable` | GET | 学期课表 |
| `/api/exams` | GET | 考试安排 |
| `/api/timetable` | GET | 已选课表 |
| `/api/academic-status` | GET | 培养方案进度 |
| `/api/logout` | POST | 退出当前登录并清理会话 |
| `/api/academic-node-courses` | GET | 读取培养方案分项课程 |
| `/api/grab/tasks` | GET/POST | 选课任务列表/创建 |
| `/api/grab/tasks/start\|stop` | POST | 启停选课任务 |
| `/api/grab/preview` | POST | 预览选课匹配结果 |
| `/api/grab/load-missing` | POST | 加载缺失的课程/教学班数据 |
| `/api/logs` | GET | 获取日志 |
| `/api/logs/clear` | POST | 清空日志 |
| `/api/logs/stream` | GET | SSE 日志流 |
| `/api/events` | GET | SSE 事件流 |
