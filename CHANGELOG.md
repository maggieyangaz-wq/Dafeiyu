# 更新日志

版本号规则见 [docs/VERSIONING.md](docs/VERSIONING.md)。每次合并到 `main` 且版本号提升后，自动工作流会打包并发布对应版本。

## [1.0.0]

首个版本。

- 三端：Windows 安装包（exe）、安卓 11 及以上（apk）、iOS 网页应用（Cloudflare 自动部署，可添加到主屏幕）。
- 对话：基于 DeepSeek 官方 chat-demo，支持深度思考、联网搜索、附件、语音输入、公式与图表、导入导出聊天记录。
- 智能体：参考 dsh（DeepSeek Harness）的工具循环，可在工作区中读写文件、运行 JavaScript、维护待办；Windows 版可直接操作本地文件夹和运行命令（每次执行前确认）。
- DSH 引擎（Windows）：一键安装官方 dsh，启动完整的 dsh 网页工作台。
- 更新：Windows 支持在应用内上传更新包直接升级；安卓支持覆盖升级；iOS 网页应用自动提示新版本。
- 只需填写自己的 DeepSeek API Key 即可使用，密钥只保存在本机。
