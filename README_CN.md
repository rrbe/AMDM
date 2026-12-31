# AMDM (Another Mongo Desktop Manager)

[English](./README.md) | [中文](./README_CN.md)

一个精简、性能优先的 MongoDB 桌面客户端，使用 NSH、系统 WebView 和 Node.js。

![AMDM 浅色主题：聚合查询、表格结果与集合结构](./docs/screenshots/table-light.png)

<details>
<summary>更多截图：文档树、深色主题与可视化 Explain</summary>

**文档树**

![嵌套订单文档、BSON 类型与集合详情](./docs/screenshots/tree-light.png)

**深色主题**

![深色 JSON 视图中的商品文档](./docs/screenshots/json-dark.png)

**可视化 Explain**

![查询执行统计与索引执行计划](./docs/screenshots/explain-light.png)

</details>

## 运行

先按 [NSH 构建说明](prototypes/nsh-webview/README.md)准备 CLI 和独立版 Node.js。默认配置保存在独立的用户目录。连接真实数据库后，写入会生效。

```bash
pnpm install --frozen-lockfile
pnpm dev                             # 启动 NSH，修改源码后重启
pnpm typecheck                       # 检查共享代码和渲染层类型
pnpm test:unit                       # 运行单元与契约测试
pnpm build                           # 打包到 dist/nsh
pnpm test:nsh                        # 运行包内与桌面交互测试
```

## 功能

- 浏览数据库 / 集合 / 索引 / 用户
- 数据内联编辑，多标签页查看
- 使用官方 Mongosh evaluator 执行查询（`find` / `aggregate` / `runCommand` …）
- 支持自动补全，保存常用查询、查看历史
- 原生导入 / 导出 JSON / JSONL / CSV / TSV / XLSX / BSON
- 连接备份、MongoDB URL 列表及其他客户端的连接格式适配
- Tree / JSON / Table / Grid / Chart 结果视图
- 可视化 explain
- 支持内网浏览器访问的 [Web 版本](docs/web.md)

桌面版可右键 Connections 标题或空白处导入／导出连接，也可右键某个连接单独导出。
支持 AMDM 备份、纯 URL 列表、Compass JSON、Studio 3T URI 文件、NoSQLBooster URI
列表，以及供 Robo 3T 粘贴使用的 URL。默认不包含密码；AMDM 备份可整体加密。
SSH 私钥和 TLS 证书仅保留路径，文件需另外迁移；标准 URL 不包含 SSH 隧道、连接名称和颜色。

## 安装与升级

从 [GitHub Releases](https://github.com/rrbe/AMDM/releases/latest) 下载适合当前系统的版本。

| 系统 | 安装包 |
|---|---|
| macOS 14 及以上，Apple Silicon | `arm64-mac.dmg` 或 `arm64-mac.zip` |
| macOS 14 及以上，Intel | `x64-mac.dmg` 或 `x64-mac.zip` |
| Windows x64 | `AMDM.Setup.*.exe` |
| Linux x64 | `.AppImage`，需要 GTK 4、WebKitGTK 6 和 Secret Service |

使用 Electron 版的用户可在设置中检查更新。建议先用口令加密并导出连接备份。
Windows 和 Linux 首次迁移请使用安装程序或 AppImage，以便导入旧版资料。
如果已经使用过 NSH 版，已有的独立资料目录会保留，其他连接可通过备份导入。
手动安装时请先退出应用。使用便携压缩包时，请解压至独立的可写目录。

开启自动检查后，应用会在后台下载可用更新。可在设置中选择安装并重启或退出时安装。
已安装 26.12.4 早期构建的用户需要手动安装一次本次重建的同版本安装包。

macOS 版本使用 ad-hoc 签名且未经 Apple 公证。首次打开时请在“隐私与安全性”中点击“仍要打开”,或执行 `xattr -dr com.apple.quarantine /Applications/AMDM.app`。

## 许可证

[GNU GPL v3.0](./LICENSE)
