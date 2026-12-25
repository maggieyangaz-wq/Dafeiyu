# 大肥鱼：给编程会话的规则

仓库主人用中文交流，回复用中文。版本号与发版规则见 [docs/VERSIONING.md](docs/VERSIONING.md) 和 README「版本与发版」。

## 最重要：不要让仓库主人收到 CI 失败邮件

推送用的是仓库主人的 GitHub 账号，正式 CI 每失败一次，就会收到一封红叉邮件。2026-12-08 到 12-11 一共 10 封，
几乎都是「先推上去、让 CI 帮忙找错」造成的：改了界面没改测试、拿 CI 当试验机。按下面的流程做，失败只出现在试跑里。

1. **推送前先在本地跑**（编程会话的容器里就能跑，Playwright 的 Chromium 已经装好）：
   - 每次推送前：`pnpm check`（类型检查、代码检查、单元测试、网页构建，约半分钟）
   - 改了界面、网页逻辑、测试或 desktop/ 时：`pnpm check:all`（再加全部网页端到端测试和电脑端单元测试，约 4 分钟）；
     只想跑某几个：`pnpm check:all -- e2e-artwork e2e-remote`
   - 没通过就不推送。
2. **PR 一律先开成草稿**（创建时带 `draft: true`）。草稿 PR 上的 CI 是**试跑**：安卓模拟器、Windows、Mac 的测试全部照常跑，
   失败的任务照样标红，但整次运行不算失败，**不会发邮件**。本地跑不了的（安卓、Windows、Mac）就靠试跑验证，在草稿上随便推。
3. **看试跑结果不能只看运行是绿的**（试跑总是绿的）。看「结果汇总」任务的摘要，或者：
   ```bash
   gh api "repos/maggieyangaz-wq/Dafeiyu/actions/runs/<run id>/jobs?per_page=100" \
     --jq '.jobs[] | [.name, .conclusion, ([.steps[] | select(.conclusion == "failure") | .name] | join(", "))] | @tsv'
   gh api "repos/maggieyangaz-wq/Dafeiyu/actions/jobs/<job id>/logs" | tail -200   # 失败任务的日志
   ```
4. **试跑跑完并且全部通过后才把 PR 转为正式**（Ready for review；Claude 云端会话里用 `gh api -X POST` 调 `repos/maggieyangaz-wq/Dafeiyu/pulls/<编号>/ccr/ready_for_review`）。
   转正式时的正式 CI 会沿用同一个提交、同一个 main 上全部通过的试跑结果（「沿用试跑结果」任务），不再重跑全部测试，
   几秒钟就绿；等它绿了再请仓库主人合并（合并要等仓库主人同意）。试跑还没跑完就转正式，试跑会被取消，正式 CI 只能全部重跑。
   - 2026-12-11 教训：试跑全绿后转正式又全部重跑，两个 Mac 任务排队 15 分钟没分到 GitHub 的 Mac 机器（容量不足）被取消，
     又发了一封失败邮件。所以同一份代码只完整跑一次，就在试跑里。
   - 「Mac 测试」写着「没跑」（⏸️）：GitHub 一直没有空闲的 Mac 机器，不是没通过，但也**不能当作通过**，不能转为正式。过一会儿用
     `gh api -X POST repos/maggieyangaz-wq/Dafeiyu/actions/runs/<run id>/rerun-failed-jobs` 只重跑它（重跑仍是试跑）。见下面「Mac 任务」。
   - main 在试跑之后变了（别的 PR 合并了），就把 main 合进来，再试跑一次。
5. **已经转为正式的 PR 还要改**：先转回草稿（`.../ccr/convert_to_draft`），推送、试跑通过，再转正式。
6. **不要另建 push 触发的临时工作流**来调试（Mac 版开发时的「Mac dev」工作流失败了 2 次，都发了邮件）。要在 GitHub 上跑就用草稿 PR。
7. 绝不为了变绿去跳过、删除、放宽测试或者加 `continue-on-error`。试跑模式只由 `ci.yml` 按草稿状态打开。

## 改界面时同步改测试

安卓模拟器测试只能在 GitHub Actions 上跑，它们直接操作下面这些界面元素。改到它们（文字、结构、显示方式、默认状态）的提交，
**同一个提交里**改 `scripts/android/` 里对应的测试，再用草稿 PR 试跑。

| 测试 | 依赖的界面和状态 |
| --- | --- |
| `upgrade-test.sh` | 界面文字含「大肥鱼 / Dafeiyu / API Key」；logcat 里的 `DafeiyuSplash: web ready after N ms`、`hidden by … after N ms`（`src/app/splash.ts`、`SplashPlugin.java`）；apk 里有 `assets/public/artwork/splash.webp`、没有 `ios-startup/`；WebView 过旧提示「无法在当前浏览器内核中运行」 |
| `scan-test.mjs` | `data-testid`：`remote-dsh`、`remote-pair-open`、`remote-scanner`（里面的 `video`）、`remote-pair-error`（文字含「没有相机权限」）、`remote-pair-scan`、`remote-pair-code-toggle`；对话框关闭按钮 `[role="dialog"] button[aria-label="关闭"]` |
| `attach-test.mjs` | 对话输入框 `textarea`；按钮「上传文件」（`uploadFile`）弹出 `role="menu"`，菜单项依次是「拍照 / 照片 / 文件」（`attachCamera` 等）；手机侧边栏：按钮「打开边栏 / 收起边栏」、`role="tablist"` 铺满屏幕、标签「智能体」（`modeAgent`）；智能体欢迎页文字「交给大肥鱼智能体」；拍的照片附件 `img[alt^="JPEG_"]` |
| 所有界面测试 | `localStorage`：`dafeiyu:api-key`、`dafeiyu:locale`、`dafeiyu:app-mode`；改键名或默认值要同步改测试 |

写测试的规矩（以前的失败都出在这几条上）：

- 每个测试自己准备初始状态（写好需要的 `localStorage`、权限），不依赖前一个测试留下的状态。
- 新加的测试元素用 `data-testid` 或无障碍名称定位，不点屏幕坐标、不点「旁边的空白处」。
- 模拟器是软件渲染，比真机慢很多：等待时间按模拟器上实测再加一倍。
- 先挂上等待再触发动作（例如 `waitForResponse` 要在点击或改窗口大小之前开始等），否则本机快的时候会等不到。
- 新加的网页端到端测试 `scripts/tests/e2e-*.mjs` 要同时加进 `build.yml` 的 web 任务（`pnpm check` 会检查）。

## Mac 任务：单独的运行，自动排队

GitHub 的 Mac 机器经常不够：任务排队 15 分钟没分到机器，GitHub 就取消它，并把它所在的**整次运行算成失败**、给启动的人发失败邮件，
`continue-on-error` 管不到（2026-12-24 PR #31 的草稿试跑就这样发了一封）。所以：

- Mac 任务（`mac-jobs.yml`）只在单独的「Mac」工作流（`build-mac.yml`）里跑，由 `scripts/ci/mac-run.mjs` 用 `GITHUB_TOKEN` 启动。
  启动人是 `github-actions[bot]`，不会给仓库主人发邮件。**不要把 Mac 任务放回 `ci.yml` / `build.yml` / `release.yml`，
  也不要自己手动启动或重跑「Mac」工作流的 test、release 运行**（那样启动人又变成仓库主人）；要重跑就重跑 CI 里的「Mac 测试」任务。
- `mac-run.mjs` 等结果：排到 14 分钟还没机器就自己取消、只重排没跑成的任务，CI 里最多排约 2.5 小时，还没有就标「没跑」。
- Mac 测试真的没通过：试跑标红，正式 CI 失败。

## 发版：每个平台各自发布

仓库主人的规定（2026-12-25）：**每个平台发版都不影响其他平台**。不要再加「等所有平台都好了才发布」的步骤。

- 合并到 `main` 并且版本号是新的，`release.yml` 就建草稿、同时开始各平台。各平台共用的界面和测试（`web` 任务）没通过时都不发布，删除草稿，运行失败。
- Windows、安卓、Mac 各自测试通过后，用 `scripts/ci/publish-files.sh` 上传自己的文件：第一个通过的把版本正式发布，后面的自己加进去
  （校验文件、发布说明由 `scripts/ci/sync-release.mjs` 按现有文件重新算，别的平台的文件不动）。
- 一个平台没通过：只有它的任务标红，**运行仍是绿的**，发布说明写「还没有」。所以**发版后要看 Release 里各平台的文件齐了再结束**，
  也可以看「发布结果」任务的摘要。Mac 在单独的运行里，最多排约 19 小时。
- 补上没通过的平台，不重新构建、不重新发布别的平台：
  - 偶发问题（下载失败、模拟器卡住、没分到机器），Windows / 安卓：只重跑它，同一个提交、同一个版本
    `gh api -X POST repos/maggieyangaz-wq/Dafeiyu/actions/runs/<Release 的 run id>/rerun-failed-jobs`
  - 偶发问题，Mac：重新排队，这个可以手动启动
    `gh api -X POST repos/maggieyangaz-wq/Dafeiyu/actions/workflows/build-mac.yml/dispatches -f ref=main -f 'inputs[mode]=attach' -f 'inputs[version]=X.Y.Z'`
  - 要改代码才能好：随下一个版本发布，不往旧版本里补。`publish-files.sh` 会拒绝把另一个提交的安装包放进同一个版本。
- 共用的测试没通过、草稿已经删除的，要重跑整个 Release 运行（`.../rerun`），不能只重跑失败的任务。

## CI 的运行环境

- 运行器镜像固定版本：`ubuntu-24.04`、`windows-2025`、`macos-15`，不用 `*-latest`（2026-12-10 `ubuntu-latest` 换成 26.04 后网页测试挂了 2 次）。
  要升级镜像就单独开草稿 PR 试跑。
- 安卓构建用 `scripts/android/ci-maven-mirror.gradle` 从 Google 的 Maven Central 镜像下载依赖（Maven Central 会对 GitHub 运行器限流返回 429）。
- 下载、安装类命令用 `scripts/ci/retry.sh <次数> <命令>` 包起来；测试不要包重试。只有依赖系统相机、权限框的模拟器测试用
  `scripts/ci/run-test.sh --retry` 重跑一次，第二次通过会记一条警告。
- 仓库主人的规定：CI 不在 GitHub 上留任何构建产物和缓存（不用 `upload-artifact`、`actions/cache`、setup-node 的 cache）。
