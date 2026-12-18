# dsh-browser-verify

写完 web 工程代码后，直接操作真实浏览器做验证的 DSH 插件。

插件用 **playwright-core + 本机 Chrome** 驱动一个有头/无头浏览器，向模型注册 7 个 browser_* 工具：
打开页面、读页面结构、点击填写、截图、看 console/网络诊断，以及一个 **一键验证** 工具
（自动起 dev server → 打开 → 走交互步骤 → 校验期望 → 收集错误 → 截图 → 写 Markdown 报告）。

## 安装

插件包自带 node_modules/playwright-core（13 MB，不下载任何浏览器二进制），依赖本机已安装的 Chrome 或 Edge。

三条安装路径任选其一：

1. **DSH 侧栏「插件」页**：添加插件 → 安装第三方插件 → 填本地绝对路径
   D:/ai-product/dsh-plugins/dsh-browser-verify → 安装并启用。
2. **CLI + 手工挂载**（dsh plugin add 只装依赖，不写 bundles）：
   powershell
   dsh plugin --profile web add link:D:/ai-product/dsh-plugins/dsh-browser-verify
   然后把 "dsh-browser-verify" 追加到 C:/Users/xinhu/.dsh/profiles/web/package.json
   的 dsh.profile.bundles 末尾，保存后 HMR 自动重组合。
3. **纯手工**：在 profile 的 dependencies 里加
   "dsh-browser-verify": "link:D:/ai-product/dsh-plugins/dsh-browser-verify"，
   在 dsh.profile.bundles 末尾加包名，再在 profile 目录执行 pnpm install。

安装成功后，下一轮对话的可用工具里会出现 browser_open 等 7 个工具（本会话内即可生效，不必重启）。

## 插件页显示

侧栏「插件」页里这个组合包显示为 **浏览器验证**（英文界面为 Browser Verify），带一句中文简介和浏览器对勾图标：名称与简介取自 `locale/zh.json`、`locale/en.json` 的 `meta` 字段，图标通过 `exports` 的 `./icon` 暴露。改了这些文件后重新打开插件页即可看到，无需重启。

## 工具

| 工具 | 用途 |
| --- | --- |
| browser_open | 启动/复用浏览器并打开（或重新加载）一个 URL，返回 URL、标题、HTTP 状态 |
| browser_snapshot | 读页面结构：aria（默认，无障碍树）/ interactive（可见元素 + 推荐选择器）/ text / html |
| browser_screenshot | 截图（可选整页或指定元素），图片直接进对话并落盘 PNG |
| browser_act | 一次执行多步：goto/click/dblclick/fill/type/press/hover/scroll/select/check/uncheck/wait/eval/assert |
| browser_diagnostics | 读累计的 console 消息、页面未捕获异常、失败请求、HTTP 4xx/5xx、浏览器对话框（按序号增量读取） |
| browser_verify | **一键验证**：可选自动起 dev server、打开页面、走步骤、校验期望、收诊断、截图、写报告 |
| browser_close | 关闭浏览器并停掉插件启动的 dev server（空闲 10 分钟也会自动关） |

## 典型用法

写完代码后直接对我说：

> 帮我把 http://localhost:5173 验证一下：打开首页，输入一条待办并点击添加，确认列表出现该文字，再截图给我。

我会调用（等价）：

    browser_verify({
      url: "http://localhost:5173",
      server: { command: "npm run dev", cwd: "D:/work/my-app" },
      steps: [
        { action: "fill", selector: "#new-todo", value: "写插件" },
        { action: "click", selector: "#add" }
      ],
      expect: { text: "写插件", noPageErrors: true, noFailedRequests: true }
    })

需要逐项排查时再用原子工具：

    browser_open({ url: "http://localhost:5173" })
    browser_snapshot({ mode: "interactive" })
    browser_act({ steps: [{ action: "click", role: "button", name: "添加" }], screenshotAfter: true })
    browser_diagnostics({ sinceSeq: 0 })

## 通过 / 未通过规则

- **失败**：步骤异常、期望未满足、页面未捕获异常（noPageErrors 默认 true）、失败请求（noFailedRequests 默认 true），
  以及显式要求时的 noConsoleErrors / noHttpErrors。
- **告警**：console.error（默认只告警，可用 expect.noConsoleErrors: true 升级为失败）、
  HTTP 4xx/5xx（默认只告警，可用 expect.noHttpErrors: true 升级）、被自动关闭的浏览器对话框。
- 也可用插件配置 failOnConsoleError / failOnHttpError 改全局默认。

## 配置（profile 的 cordis.patch.yml 该行 config 下，全部可选）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| chromePath | 自动探测 | Chrome/Edge 可执行文件路径 |
| headless | false | 默认有头可见；true 无头 |
| viewportWidth / viewportHeight | 1440 / 900 | 视口尺寸 |
| timeoutMs | 20000 | 页面操作默认超时 |
| launchTimeoutMs | 30000 | 浏览器启动超时 |
| userDataDir | 空 | 持久化用户目录；需要保留登录态时配置（会话 cookie 仍可能丢） |
| artifactsDir | 系统临时目录下的 dsh-browser-verify | 截图与报告默认产物目录 |
| idleTimeoutMs | 600000 | 空闲多久自动关浏览器 |
| args | [] | 追加的 Chrome 启动参数 |
| failOnConsoleError / failOnHttpError | false | 是否默认把这两类问题判为失败 |

## 产物

- 截图：artifactsDir/verify-时间戳/viewport.png、fullpage.png，或工具传入的 path
- 报告：artifactsDir/verify-时间戳.md，或用 reportPath 指定到工程目录内
- 报告含：结论、期望校验表、步骤表、console/页面异常/失败请求/HTTP 错误/对话框、截图路径

## 自测

    cd D:/ai-product/dsh-plugins/dsh-browser-verify
    node test/smoke.mjs

自测会用假的 Host context 加载插件、校验全部工具 schema，并对 test/fixture 页面真实跑一遍
open / snapshot / act / screenshot / diagnostics / verify / 自动起 dev server / close（31 项断言）。

## 安全与边界

- 浏览器以当前用户身份在**沙箱之外**运行，和普通 Chrome 权限相同：不要让它访问不可信站点，不要在里面登录敏感账号。
- 默认使用有头窗口，你能看到每一步操作；无头模式传 headless: true。
- 每次启动使用临时 profile，不继承你日常 Chrome 的登录态（需要时配置 userDataDir）。
- browser_verify 的 server 只会在目标 URL 不可访问时启动命令，并在 browser_close/空闲超时时用 taskkill /T /F 结束整棵进程树。
- 页面里的 dialog（alert/confirm/prompt）会被自动关闭并记入诊断，避免卡住流程。
- Playwright 走 --remote-debugging-pipe，需要 DSH 以完整文件权限运行（本机 profile 已是该模式）。

## 已知限制

- 只驱动本机 Chrome/Edge，不连接你日常已打开的 Chrome 实例（Chrome 136+ 已禁止默认数据目录的远程调试）。
- 同一时刻每个 agent 一个浏览器会话；不同 agent 各自独立。
- 减少回传体积：browser_snapshot 的 maxChars、browser_diagnostics 的 limit 都会截断长文本。
