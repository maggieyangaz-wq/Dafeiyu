# 大肥鱼（Dafeiyu）

大肥鱼是一个整合 DeepSeek 对话与 dsh（DeepSeek Harness）智能体能力的跨平台应用，只需要填写你自己的 DeepSeek API Key 就能使用。

| 平台 | 形式 | 获取方式 | 升级方式 |
| --- | --- | --- | --- |
| Windows 10/11（64 位） | 安装包 `Dafeiyu-X.Y.Z-Windows-x64-Setup.exe`（可选择安装位置） | [Releases](https://github.com/maggieyangaz-wq/Dafeiyu/releases/latest) | 应用内：设置 → 关于与更新 → 检查更新（自动下载安装），或上传更新包（`…-Update.zip`）；也可以直接运行新版安装包 |
| Mac（Apple 芯片，macOS 12 及以上） | 磁盘映像 `Dafeiyu-X.Y.Z-macOS-arm64.dmg`（打开后拖进「应用程序」） | [Releases](https://github.com/maggieyangaz-wq/Dafeiyu/releases/latest) | 应用内：设置 → 关于与更新 → 检查更新（自动下载并替换），或上传更新包（`…-macOS-arm64-Update.zip`）。没有 Apple 开发者签名，第一次打开会被拦下（可能说「已损坏」）：在「终端」运行 `xattr -dr com.apple.quarantine /Applications/Dafeiyu.app` 放行一次，见下面「Mac 第一次打开」 |
| 安卓 11 及以上 | `Dafeiyu-X.Y.Z-Android.apk` | [Releases](https://github.com/maggieyangaz-wq/Dafeiyu/releases/latest) | 直接安装新版 apk 覆盖升级，数据保留 |
| iOS / iPadOS | 网页应用（PWA） | 把发布页的网页版离线包（`…-Web.zip`）部署到自己的网站，用 Safari 打开 → 分享 → 添加到主屏幕 | 重新部署新版的离线包后，应用内提示刷新 |

### Mac 第一次打开

大肥鱼没有 Apple 开发者签名（用的是免费的本机签名），浏览器下载的 App 第一次打开时会被 macOS 拦下，提示「无法验证」或「已损坏，应移到废纸篓」，只有「完成」「移到废纸篓」之类的按钮。App 没有坏，不要移到废纸篓：

1. 打开 `.dmg`，把 Dafeiyu 拖进「应用程序」。
2. 打开「终端」（⌘ 空格，输入「终端」），粘贴下面这行并回车（没有输出是正常的）：

   ```sh
   xattr -dr com.apple.quarantine /Applications/Dafeiyu.app
   ```

3. 到「应用程序」里双击 Dafeiyu。

只需要做一次，以后用应用内的「检查更新」升级不用再做。提示框里有「完成」按钮时，也可以到 系统设置 → 隐私与安全性，在最下面点「仍要打开」；提示「已损坏」时那里没有这个按钮，只能用终端。`.dmg` 里的「打不开请看这里.txt」写的是同样的步骤。

## 功能

- **对话**：基于 DeepSeek 官方 [chat-demo](https://github.com/deepseek-ai/chat-demo)（MIT），支持深度思考、联网搜索、附件、语音输入、公式与 Mermaid 图表、导入导出聊天记录。
- **智能体**：参考 [dsh](https://github.com/deepseek-ai/deepseek-harness) 的工具循环。模型可以读写工作区文件、运行 JavaScript、维护待办清单，并可联网搜索、阅读链接（DeepSeek 服务端联网工具）。任务不限步数，只在原地重复同样的操作时自动停下；输入框可直接附带图片和文档（与对话相同的格式与限制）。主模型不能看图（DeepSeek V4 Pro）时，由设置里的「备用看图模型」（默认 DeepSeek Flash）先识别图片再交给主模型。所有平台都可使用浏览器内的虚拟工作区，Windows 和 Mac 版还可以选择本地文件夹并运行命令（写入和执行前会请求确认）。
- **账户余额**：侧边栏底部和 设置 → 数据管理 显示 DeepSeek 账户余额（`GET /user/balance`，使用同一个 API Key）。
- **第三方模型额度**：侧边栏底部（「设置」上面）每个平台一行，显示 DSH 里已添加的第三方模型的余额或编程套餐剩余额度，设置 → 数据管理 → 其他平台额度 里有详细说明。Windows / Mac 的主进程读 DSH 的设置和 Key（Key 不交给页面），大肥鱼开着时（包括只在托盘里）每 5 分钟查一次，点一下或从 DSH 页面切回来时马上查；查到的结果随 DSH 状态通过远程操控的中转发给配对的手机，所以安卓和 iPhone 网页应用在配对后也能看到（中转保存最近一次的结果，电脑关机时显示最后的数字和更新时间；旧版中转原样转发，不用重新部署）。各家接口：

  | 平台 | 查询接口 | 显示 |
  | --- | --- | --- |
  | Kimi 开放平台 | `GET api.moonshot.cn` / `api.moonshot.ai` `/v1/users/me/balance` | 可用余额（现金、代金券） |
  | 硅基流动 | `GET api.siliconflow.cn/v1/user/info`（国际站的接口已停用） | 总余额（充值、赠送） |
  | 阶跃星辰 | `GET api.stepfun.com` / `api.stepfun.ai` `/v1/accounts` | 可用余额 |
  | OpenRouter | `GET openrouter.ai/api/v1/key` | 这把 Key 的限额剩余（没设限额时显示已用） |
  | 智谱 GLM / Z.ai Coding Plan | `GET open.bigmodel.cn` / `api.z.ai` `/api/monitor/usage/quota/limit`（Key 不带 Bearer） | 5 小时、每周剩余百分比 |
  | Kimi Code 会员 | `GET api.kimi.com/coding/v1/usages` | 5 小时窗口、总额度剩余百分比 |
  | MiniMax Token Plan | `GET api.minimaxi.com` / `api.minimax.io` `/backend/account/token_plan/remains_percent` | 各窗口剩余百分比 |

  后三家是编程套餐，接口不在公开 API 文档里（官方插件和控制台在用）；按量付费的 Key 查不了套餐额度，这种不显示。OpenAI、Claude、Gemini 等要另建管理员 Key 或根本没有余额接口，暂不支持。
- **DSH 引擎（Windows / Mac）**：在应用内一键安装官方 `@deepseek-ai/dsh`（自动下载便携版 Node.js 24，可选国内镜像），启动后完整的 dsh 网页工作台直接显示在「DSH 引擎」页面里（顶栏可以刷新、在浏览器中打开、停止），也可以设置成打开大肥鱼时自动启动。官方出了新版 dsh 时，页面会提示，点「更新 DSH」只换 dsh 包，不重新下载 Node.js，会话和设置不动；DSH 正在运行时不用先停止，大肥鱼会在后台停止、更新，再自动重新启动（更新失败时启动原来的版本）。
- **关于与更新**：显示版本号，检查 GitHub 最新版本。Windows 和 Mac 有两种升级方式：“检查更新”从 GitHub 发布页下载更新包，用发布页的 `SHA256SUMS.txt` 和包内清单双重校验后一键升级（GitHub API 限流时自动改用发布文件检查）；“上传更新包”选择或拖入下载好的 `…-Update.zip` 升级。两种方式都校验应用、平台、版本号与 SHA-256，禁止降级，并沿用原来的安装位置。

API Key 只保存在本机（浏览器存储 / 应用数据目录），请求直接发往 `api.deepseek.com`，不经过任何中转服务器。

## 开发

需要 Node.js 24、pnpm 10（`corepack enable`）。

```bash
pnpm install
pnpm dev                 # 本地开发服务器
pnpm build               # 生成 dist/（网页 / iOS 网页应用，也是安卓与 Windows 的界面）
pnpm type && pnpm lint && pnpm test
node scripts/tests/e2e-web.mjs   # Web 端到端测试（Playwright，模拟 DeepSeek 接口）
node scripts/tests/e2e-artwork.mjs   # 配图与开屏层测试
```

### 图标与配图

应用图标和界面配图都是同一个角色「小鲸鱼女仆」，生成的图片已提交到仓库，CI 不需要重新生成：

- `node scripts/render-icons.mjs`：从 `assets/icon-source.png` 生成三端图标。
- `node scripts/render-artwork.mjs`：从 `assets/artwork/` 生成 `public/artwork/`（新对话页横幅和插画卡片、头像、智能体欢迎页、加载等待、竖版和横版开屏静态图）和 `public/ios-startup/`（iPhone 各机型的系统开屏图，并更新 `src/index.html` 里的链接）。
- `node scripts/encode-splash-video.mjs <竖版.mp4> <横版.mp4>`：用 ffmpeg 把开屏动画原片压缩成 `public/artwork/splash.mp4`、`splash-landscape.mp4`（第一帧要与 `splash.webp`、`splash-landscape.webp` 一致）。
- 开屏：网页版、Windows 版、iPhone / iPad 主屏幕网页应用、安卓 App 都播放开屏动画（`src/index.html` 的开屏层），竖屏播竖版、横屏播横版，至少 3 秒、应用就绪后淡出，点一下跳过。安卓在系统启动图标之后先由原生开屏层显示同一张静态图，网页开屏层画出来后交给网页；iPhone 主屏幕网页应用先显示系统开屏图，再由网页开屏层接上。`ios-startup/` 只部署到 Cloudflare，安卓 apk 和 Windows 安装包都不打包。已经添加到主屏幕的 iPhone 可能要删掉图标、重新「添加到主屏幕」才会用上新的系统开屏图（网页内的开屏层不受影响）。

### Windows / Mac 桌面端（`desktop/`，Electron）

```bash
pnpm build
cd desktop && npm ci
npm run build && npm run type
node --test scripts/test-update.mjs scripts/test-online-update.mjs scripts/test-mac-update.mjs   # 更新包校验、检查更新（本地模拟 GitHub Releases）、Mac 升级脚本测试
node scripts/test-dsh.mjs                              # DSH 引擎安装与启动测试（下载约 1GB）
npx electron-builder --config electron-builder.config.mjs --win nsis --x64   # 在 Windows 上生成安装包
node ../scripts/make-update-package.mjs release/Dafeiyu-X.Y.Z-Windows-x64-Setup.exe   # 生成应用内更新包
# Mac（在 Mac 上）：.dmg 用免费的本机签名（ad-hoc），应用内更新包里是用 ditto 压缩的 Dafeiyu.app
npx electron-builder --config electron-builder.config.mjs --mac dmg --arm64
ditto -c -k --keepParent release/mac-arm64/Dafeiyu.app Dafeiyu-X.Y.Z-macOS-arm64-App.zip
node ../scripts/make-update-package.mjs Dafeiyu-X.Y.Z-macOS-arm64-App.zip release
```

Mac 版的升级：应用校验更新包后写一个 sh 脚本并退出，脚本等它退出后解压新的 Dafeiyu.app、检查签名、替换旧的并重新打开（`desktop/src/macUpdate.ts`）；没换成功时保留旧版，下次打开提示原因，记录在 `~/Library/Logs/Dafeiyu/update.log`。大肥鱼要放在能写入的位置（「应用程序」），直接从磁盘映像打开时会提议移过去。

### 安卓（`android/`，Capacitor）

```bash
pnpm build && pnpm exec cap sync android
cd android && ./gradlew assembleRelease
```

正式签名只在 GitHub Actions 中进行，密钥来自仓库密钥 `ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`。正式证书指纹登记在 `android/release-cert.sha256`，发版时会校验，保证所有版本都能覆盖升级。

电脑端更新包（完整包和只更新界面的小更新包）在 GitHub Actions 里用仓库密钥 `DFY_UPDATE_SIGNING_KEY`（32 位以上的随机密码）签名，应用内置由它推出的公钥，检查更新下载的包和手动上传的包都要签名对得上才会安装。发版缺这个密钥会直接失败；这个密码不要改，改了以后已安装的旧版不认新包，只能重新下载安装。

### iOS 网页应用（Cloudflare）

`wrangler.jsonc` 把 `dist/` 作为 Cloudflare Workers 静态资源部署。Cloudflare Workers Builds 已连接本仓库，`main` 分支更新后自动执行 `pnpm run build` 和 `npx wrangler deploy`。

## 版本与发版

版本号规则见 [docs/VERSIONING.md](docs/VERSIONING.md)，更新内容见 [CHANGELOG.md](CHANGELOG.md)。

1. 在拉取请求中运行 `node scripts/version.mjs bump patch`（或 `minor` / `major`），并在 `CHANGELOG.md` 写上本版本的条目。
2. 拉取请求会运行 CI：三端构建、单元测试、Web 端到端测试、安卓模拟器（安卓 11 与 15）安装与覆盖升级测试、Windows 安装到自定义位置、上传更新包升级、检查更新在线升级与卸载测试，Mac（Apple 芯片运行器）从 .dmg 安装、检查更新与上传更新包升级、更改数据存放位置测试，Windows 和 Mac 的 DSH 引擎安装测试（含官方 DSH 桌面版）。CI 只构建和测试，不保存任何构建文件或缓存，不占用仓库存储空间。拉取请求先开成草稿：草稿上的 CI 是试跑，失败不会让整次运行失败、不发失败通知；全部通过后转为正式，沿用试跑的结果。Mac 测试在单独的运行里排队，GitHub 没有空闲的 Mac 机器时自动重新排队，一直没排到会标成「没跑」，不算通过。编程会话的完整规则见 [CLAUDE.md](CLAUDE.md)。
3. 合并到 `main` 后，Release 工作流先建草稿 Release，跑各平台共用的测试（没通过就都不发布），然后 Windows、安卓、Mac 各自构建、测试、发布，互不等待：第一个通过的平台创建 `vX.Y.Z` 标签并正式发布，后面通过的加进同一个版本，`SHA256SUMS.txt` 和发布说明跟着更新。没通过的平台不影响别的，在发布说明里写明「还没有」；重跑通过后单独补上，别的平台不重新构建、不重新发布。每个版本还附带源码快照和网页包。Cloudflare 同时部署 iOS 网页应用。

## 许可

MIT。界面基于 DeepSeek chat-demo（MIT），见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。dsh 由用户在应用内从 npm 安装，不随本应用分发。
