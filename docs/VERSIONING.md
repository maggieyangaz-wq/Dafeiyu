# 大肥鱼统一版本号规则

## 单一来源

根目录 `package.json` 的 `version` 字段是唯一的版本号来源。其他地方都从它派生，不要手动修改：

| 用途 | 规则 | 示例（1.2.3） |
| --- | --- | --- |
| 版本号 | `MAJOR.MINOR.PATCH`，各段为不带前导零的整数 | `1.2.3` |
| Git 标签 / Release | `v` + 版本号 | `v1.2.3` |
| 安卓 versionName | 版本号 | `1.2.3` |
| 安卓 versionCode | `MAJOR × 1000000 + MINOR × 1000 + PATCH` | `1002003` |
| Windows 文件版本 | 版本号 + `.0` | `1.2.3.0` |
| Windows 应用版本（`app.getVersion()`） | 版本号 | `1.2.3` |
| 网页应用 | 构建时写入页面与 `version.json` | `1.2.3` |

取值范围：`MINOR`、`PATCH` 为 0–999，`MAJOR` 不超过 2099（安卓 versionCode 上限 2100000000）。在这个范围内 versionCode 随版本号严格递增，所以新版本总能覆盖安装旧版本，旧版本不能覆盖新版本。

## 何时提升

- `PATCH`：问题修复、小改进。
- `MINOR`：新功能、界面变化。
- `MAJOR`：不兼容的数据或使用方式变化。

## 怎么提升

```bash
node scripts/version.mjs bump patch    # 或 minor / major / 具体版本号
node scripts/version.mjs show          # 查看版本、标签、versionCode 与产物文件名
node scripts/version.mjs check         # 校验 desktop/package.json 是否同步
```

`bump` 会同时更新根目录与 `desktop/` 的 `package.json`、`package-lock.json`。安卓工程和网页构建在构建时读取根目录版本，不需要额外修改。

## 发布产物命名

| 文件 | 内容 |
| --- | --- |
| `Dafeiyu-X.Y.Z-Windows-x64-Setup.exe` | Windows 安装包（当前用户安装，无需管理员权限） |
| `Dafeiyu-X.Y.Z-Windows-x64-Update.zip` | Windows 应用内更新包：`manifest.json` + 安装包 |
| `Dafeiyu-X.Y.Z-Android.apk` | 安卓 11+ 正式签名安装包 |
| `Dafeiyu-X.Y.Z-Web.zip` | 网页应用静态文件 |
| `Dafeiyu-X.Y.Z-Source.zip` | 源码快照（`git archive`） |
| `SHA256SUMS.txt` | 以上文件的 SHA-256 |

## Windows 更新包格式

`manifest.json` 字段：`app`（固定 `dafeiyu`）、`kind`（`windows-installer`）、`platform`（`win32`）、`arch`（`x64`）、`version`、`versionCode`、`file`（包内安装包文件名）、`sha256`、`size`、`createdAt`、`commit`。

应用导入更新包时依次校验：是否为大肥鱼的包、平台与架构、版本号是否高于当前版本（相同或更低都会拒绝）、安装包 SHA-256。校验通过后解出安装包，退出应用，静默覆盖安装并自动重新打开。

## 测试用版本号覆盖

环境变量 `DFY_VERSION` 可以临时覆盖版本号，只用于 CI 生成“下一版本”的升级测试包，这些测试包不会发布。
