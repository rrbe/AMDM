# NSH 迁移调研

**建议 AMDM 继续使用 Electron，保留现有 React 界面和官方 Mongosh。** 若要移除 Electron，同时保留桌面与 Web 共用的前端和已有脚本，可以用 NSH 的系统 WebView 承载 React，再由 Rust 调用常驻 Node.js 子进程。

本机原型中，复用同一份前端时，NSH WebView 启动到首张表格的中位耗时增加 27%，从 JSON 切回表格增加 57%。使用系统 WebView 可以省去随应用分发的 Chromium，仍需打包 Node.js 和 [Mongosh 运行文件](../scripts/build-mongosh-runtime.mjs)。**完整安装包大小和总内存尚未实测。**

**界面和查询引擎可以独立选型。** 两个 Rust Shell 原型在本机查询中更快，但都改变了部分脚本的行为。查询实验没有启动 NSH，这部分加速可以在 Electron 下单独验证。

| 迁移方案 | 可复用的部分 | 主要代价 |
| --- | --- | --- |
| NSH + 系统 WebView | 现有 React、样式、CodeMirror 和 ECharts | 适配 `window.api`，分别验证三端的渲染和交互 |
| NSH 原生控件 | 查询接口、数据模型和部分纯计算逻辑 | 重写桌面视图，桌面和 Web 分别维护界面 |
| Rust 调用常驻 Node.js | AMDM 现有官方 Mongosh、Node 驱动和结果会话 | 分发 Node.js，管理子进程、取消和大结果传输 |
| Rust 驱动 + QuickJS | 两个候选库能执行常用读写脚本 | 异步执行顺序、事务、`driverDb` 和回退翻页行为存在差异 |

2026-12-12 在 Apple M1 Pro、macOS 27.0.1 上验证。基线为 AMDM 26.12.1（`5d27c3e`）和 Electron 44.9.1，原型使用 [NSH 0.9.0](https://github.com/longbridge/nsh/releases/tag/v0.9.0)（`24aaed6`）和 Rust 1.99.1。下文分别测量界面和查询，不能把两组耗时相加推算完整客户端的响应时间。

## 现有 UI 能保留到什么程度

**用 WebView 可以沿用前端代码，仍会有可见的渲染差异。** AMDM 的[桌面入口](../src/renderer/src/main.tsx#L107)与 [Web 版](web.md)共用 React DOM。原型用 Electron 和 NSH 的 WKWebView 加载同一份 React 生产构建，通过测试用的 [`window.api`](../src/renderer/src/main.tsx#L25) 返回相同的连接和 50 条记录。

- 两端在明暗主题下的主要布局尺寸一致。在 1240 × 800 px 的内容区内，侧栏宽 270 px，编辑器为 941 × 142 px，表格可视区为 969 × 481 px，挂载了 231 个单元格。
- 同样用 13 px JetBrains Mono 测量 `{ tags: [ 2 ] }`，Electron 得到 116.99982 px，WKWebView 得到 117.00002 px。[列宽计算](../src/renderer/src/lib/tableColumnWidths.ts#L45)向上取整再加 21 px，最终列宽分别为 138 和 139 px。前者出现省略号，后者显示完整文本。验收时还需检查临界列宽下的截断、换行和编辑焦点。

**NSH 支持 TSX，原生控件仍需重写视图。** [NSH 的 TSX](https://nsh.dev/docs/rust/) 使用 [signal](https://nsh.dev/docs/reactivity/) 驱动原生控件，桌面 QuickJS 环境[支持部分 npm 包](https://nsh.dev/docs/project-structure/#npm-packages)。实测原生 TSX 里 `typeof document`、`typeof window` 和 `typeof HTMLElement` 都是 `undefined`。AMDM 的 [Renderer](../src/renderer) 有 64 个 TSX 文件，其 [React 入口依赖 DOM](https://react.dev/reference/react-dom/client/createRoot)。TSX 语法相同，组件依赖的运行环境不同。

### 同一份 React 界面的耗时

| 操作 | Electron 中位数 / P95 | NSH + WKWebView 中位数 / P95 | 中位数变化 |
| --- | ---: | ---: | ---: |
| 启动到首张表格 | 887 / 925 ms | 1128 / 1140 ms | +27% |
| 从 JSON 切回表格 | 33.4 / 40 ms | 52.5 / 68 ms | +57% |

两个测试窗口从同一个本机 HTTP 服务加载页面，排除数据库查询。预热后每端交替启动 8 次，每次跳过首次切换，记录后续 6 次，共 48 次切换。启动从创建宿主进程计到表格挂载、字体就绪并经过两次动画帧回调。切换从设置视图计到表格内容挂载后再过一帧。

这两个指标衡量窗口获得绘制机会的时间。切回表格的中位数相差约 19 ms。启动样本只有 8 个，P95 即最慢的一次。结果仅覆盖这台 Mac 上的 WebView 原型，NSH 原生表格、完整客户端和其他平台的表现仍待测量。

### 采用原生控件时的工作量

| 当前功能 | NSH 已提供 | AMDM 需要实现或验证 |
| --- | --- | --- |
| [ECharts 图表](../src/renderer/src/components/results/ChartView.tsx) | [Plot](https://nsh.dev/elements/plot/) 覆盖当前的柱状图、折线图和饼图，支持多系列和悬停提示 | 保留[高精度分组聚合、原始数值和时区](../src/renderer/src/lib/resultChart.ts)，重做字段与图形联动。[离屏画布](https://nsh.dev/modules/nsh-canvas/#offscreencanvas)可编码 PNG，需验证能否按两倍分辨率导出带坐标轴和图例的完整图表。 |
| [CodeMirror 编辑器](../src/renderer/src/components/shell/ShellEditor.tsx) | [Editor](https://nsh.dev/elements/editor/) 支持 JavaScript 高亮、折叠、查找替换、补全列表、行内提示和诊断标记 | [Mongosh 类型、实时集合名、局部作用域和诊断规则](renderer.md#shell-editor)由应用提供。需接入新的解析和补全逻辑，核对当前语句执行、快捷键和中文输入法。 |
| [表格](../src/renderer/src/components/results/TableView.tsx)、[树](../src/renderer/src/components/results/TreeView.tsx)和[卡片](../src/renderer/src/components/results/GridView.tsx) | [DataTable](https://nsh.dev/elements/data-table/) 支持行列双向虚拟化、固定列、分组表头和按需取行。[Tree](https://nsh.dev/elements/tree/) 按可见行渲染 | 实现 BSON 单元格编辑、多选复制、嵌套字段和高度随文档变化的卡片。用宽表验证滚动时的编辑焦点、拖动列和切换标签后的状态恢复。 |

**保留部分 Web 组件可减少重写量。** 可将 CodeMirror 或 ECharts 打包为本地页面嵌入 [WebView](https://nsh.dev/elements/web-view/)，页面仍运行 JavaScript。双向 [`postMessage`](https://nsh.dev/modules/nsh-webview/#talking-to-the-page) 传字符串，建议只传编辑增量或图表数据点。复用整个界面还要适配 [`window.api`](architecture.md#process-boundaries)，分批传输 EJSON。[`evaluate`](https://nsh.dev/modules/nsh-webview/#evaluating-scripts) 另有脚本和 JSON 返回值各 1 MiB 的限制。

## Shell 能否兼容已有查询

在 AMDM，[双击集合](../src/renderer/src/components/explorer/Explorer.tsx#L1317)会生成 `db.items.find({}).sort({ _id: -1 }).limit(100)` 这类可编辑脚本，查看索引也会生成脚本。它们与手写查询都经过 [`runShell`](../src/renderer/src/store/useAppStore.ts#L1460-L1530)。[Web 服务](../src/web/server.ts#L460-L505)已经在 Electron 之外调用同一个 [`executeShell`](../src/main/mongo/shellEngine.ts)。

MongoDB 官方 [Rust 驱动](https://www.mongodb.com/docs/drivers/rust/current/)负责数据库操作，[Mongosh](https://www.mongodb.com/docs/mongodb-shell/) 还负责解释 JavaScript、处理异步调用和管理 Shell 状态。纯 Rust 应用可以直接调用驱动做结构化查询和聚合。要继续执行用户保存的 JavaScript 脚本，仍需 JavaScript 运行时。**本次验证的两个 Rust Shell 都无法直接替换 AMDM 的执行引擎。**

### 同一批脚本的对照结果

在 MongoDB 8.2.1 临时单节点副本集上，用相同脚本对照 14 个 Shell 行为和 2 个 AMDM 特有行为。[Nordpil](https://github.com/LajnaLegenden/nordpil/tree/6c6ae0920755a7f3336f8cae8929390287134884/crates) 和 [Rongo](https://github.com/yamete-jpy/rongo/tree/5ce6523406c80b3dfeb7abec80ed644428cde2c7/crates) 都嵌入 QuickJS，使用 MongoDB Rust 驱动 3.9.1。案例针对已知兼容风险选取，通过数不能换算为总体兼容率。

| 场景（案例数） | AMDM | Nordpil | Rongo | Rust + 常驻 Node 官方引擎 |
| --- | --- | --- | --- | --- |
| 查询链、聚合、增删改查、五种 BSON、普通回调写入后计数、抛错前输出（6） | 通过 | 通过 | 通过 | 通过 |
| `hint`、`bulkWrite`（2） | 通过 | 通过 | 失败 | 通过 |
| `runCommand` 的 ping、`getIndexes`（2） | 通过 | 失败 | 通过 | 通过 |
| 顶层 `await`、`rs.status()`、启动会话并提交事务（3） | 通过 | 失败 | 失败 | 通过 |
| `forEach` 异步回调后的输出（1） | `1,2,3` | 空字符串 | 空字符串 | `1,2,3` |
| AMDM 的 `driverDb`（1） | 通过 | 未定义 | 未定义 | 通过 |
| 外部修改后回到已读页（1） | 首次值 | 修改后值 | 修改后值 | 首次值 |
| **合计** | **16/16** | **8/16** | **8/16** | **16/16** |

**脚本执行成功也可能给出不同结果。** 在 `n` 为 1、2、3 的三条记录上运行以下脚本，两个候选库都在异步回调完成前执行了 `print`，全程没有抛错。

```js
const seen = []
db.items.find().sort({ n: 1 }).forEach(async item => {
  await Promise.resolve()
  seen.push(item.n)
})
print(seen.join(","))
```

因此，替换引擎时要比对输出顺序、返回值、BSON 类型和数据库实际写入，还要区分差异发生在哪一层。

- **事务差异出在 Shell 的会话接口。** 两个候选库执行原脚本时都在 `startSession()` 处失败。独立调用 Rust 驱动可以完成提交和回滚，结果经 Node 驱动回读确认。
- **回退翻页时看到的值取决于宿主如何缓存结果。** 脚本先写入并打印一次，再读取两页。外部修改第一页的非排序字段后回退，四条路径都只写入和打印一次。AMDM 的[结果会话](../src/main/mongo/shellResults.ts)保留已读页，两个候选库的原生分页接口重新查询。要保持 AMDM 的回退体验，宿主仍需管理已读页缓存和游标。

现有 [Mongosh](../test/integration/mongoshCore.test.ts)、[Shell 行为](../test/integration/shellBehavior.test.ts)、[分页](../test/integration/shellPaging.test.ts)和 [EJSON](../test/contract/ejson-roundtrip.test.ts) 四个测试文件合计 226 项通过。这是当前 Node 实现的基线，四条路径的对照范围限于上表的 16 个案例。

### 保留官方 Mongosh 的实现方式

- [实际执行路径](../src/main/mongo/mongoshCore.ts)用 Node 的 `vm.Script` 执行 [官方 evaluator](../src/main/mongo/mongoshVendor.ts) 处理过的 JavaScript。`db` 通过 [CompassServiceProvider](https://github.com/mongodb-js/mongosh/blob/main/packages/service-provider-node-driver/src/compass/compass-service-provider.ts) 使用 Node 的 `MongoClient`，`driverDb` 直接提供同一连接上的 Node Driver 方法。两者都依赖 Node 对象。单独嵌入 QuickJS 或 V8 还要实现这些接口、隐式等待、事务回调、输出顺序和异常语义。兼容范围见 [Mongosh 矩阵](mongosh-compatibility.md)。
- [结果会话](../src/main/mongo/shellResults.ts)持有活游标、原始查询条件和已读页的临时文件。一次调用 [`mongosh --eval --json`](https://www.mongodb.com/docs/mongodb-shell/reference/options/) 只能交回输出，进程退出时无法继续操作原来的游标。
- 若迁移窗口，建议只保留一套数据库连接。让随应用分发的常驻 Node 子进程持有 [MongoClient、SSH 隧道](../src/main/mongo/sessionManager.ts)、Mongosh、游标和缓存。Rust 管理窗口、系统凭据、文件选择和进程生命周期。沿用 [`execute / page / total / abort / release`](../src/shared/ipc.ts#L172-L180) 的语义，通过私有管道按请求 ID 通信，执行中仍能接收取消。进程异常退出时使关联结果失效，禁止自动重跑脚本。把普通查询切给 Rust、Shell 留给 Node 会引入第二个连接池，两个驱动也无法共享现成的会话或游标。
- 若必须移除 Node.js，官方 [Browser Runtime](https://github.com/mongodb-js/mongosh/blob/main/packages/browser-runtime-core/src/open-context-runtime.ts) 允许传入 JavaScript 执行环境和 [ServiceProvider](https://github.com/mongodb-js/mongosh/blob/main/packages/service-provider-core/src/service-provider.ts)。可以评估用 Rust 实现底层读写、管理命令、会话和游标桥接，但仍要运行 JavaScript，且 AMDM 的 `driverDb` 需要另外兼容。社区同名 [Rust mongosh](https://docs.rs/crate/mongosh/latest) 只解析特定命令，作者明确说明它不执行通用 JavaScript。

## 查询性能与界面性能分开看

下表均为中位数，单位为毫秒。首查包含启动执行进程、连接数据库和首次返回 50 条记录。后续查询复用连接，每次重新执行脚本。

| 执行路径 | 首查 50 条 | 后续查 1 条 | 后续查 50 条 | 聚合 200 条求和 |
| --- | ---: | ---: | ---: | ---: |
| Node 直接运行 AMDM 官方引擎 | 349.40 | 5.56 | 7.91 | 5.99 |
| Rust + Nordpil | 23.80 | 1.51 | 4.86 | 1.87 |
| Rust + Rongo | 12.76 | 2.08 | 5.42 | 2.44 |
| Rust + 常驻 Node 官方引擎 | 359.73 | 5.63 | 8.61 | 6.17 |

**由 Rust 通过管道调用常驻 Node.js 时，官方引擎的查询耗时略有增加。** 后续查 50 条的中位数从 7.91 ms 增至 8.61 ms，相差 0.70 ms。两个 QuickJS 实现的首查和后续查询耗时都更短，脚本兼容性仍有上述缺口。

测试使用 Node.js 26.8.1 和 Rust release 构建。本地副本集有 200 条记录，`n` 上有索引，每条含 40 个字符串字段和嵌套数据。四条路径使用相同的标准输入输出协议，官方引擎使用内联序列化。每次校验实际返回值。按轮次交替顺序，排除预热后，每条路径共 16 次首查，每种后续查询各 192 次。查 50 条使用 `sort({ n: 1 }).limit(50).toArray()`，不含后续翻页、Electron IPC 或视图渲染。

## 其他本机验证

以下实验使用生成的数据，涉及 Node.js 的实验使用本机运行时。原生控件演示、独立驱动测试与上面的性能对照分别进行。

| 实验 | 观察结果 |
| --- | --- |
| 纯 Rust 桌面程序 → MongoDB Rust 驱动 → NSH 原生组件 | 以每批两行读取四条记录，合计 50。原生 [DataTable](https://nsh.dev/elements/data-table/) 和 [Plot](https://nsh.dev/elements/plot/) 显示表格、柱状图、折线图和饼图。[Editor](https://nsh.dev/elements/editor/) 显示 JavaScript 高亮，查询由 Rust 调用驱动执行。 |
| 相同的 Rust 窗口 → Node 子进程 → AMDM 的 Mongosh | Rust 经标准输入发送包含 `const min = 1` 和 `db.items.find({n: {$gte: min}}).sort({n:1}).limit(4)` 的脚本，按结果 ID 读取第二页，释放游标后用原生控件显示同样的四行和三张图。此路径无需 WebView。 |
| NSH 的 macOS 开发宿主 → Node.js 24.22.1 子进程 → AMDM 现有 [Shell 引擎](../src/main/mongo/shellEngine.ts) | 脚本写入一次并查询四行，每页两行，前进再回第一页后数据库仍只有一次写入。释放结果后用 `driverDb` 计数返回 4。 |
| 同一窗口的 WKWebView 加载本机临时网页，复用 [ShellEditor](../src/renderer/src/components/shell/ShellEditor.tsx) 和 [ChartView](../src/renderer/src/components/results/ChartView.tsx) | CodeMirror 接受程序插入的中文，补全 worker 对 `db.items.` 返回 70 项且包含 `find`。三种图表均读到查询值 5、10、15、20，并生成两倍分辨率的 PNG 数据。中文输入法、点击下载保存文件、离线安装包仍待验证。 |
| [Rust 驱动 3.11.0](https://docs.rs/mongodb/3.11.0/mongodb/) 和 [bson 3.1.0](https://docs.rs/bson/3.1.0/bson/enum.Bson.html#method.into_canonical_extjson) | 将 [17 个标量及 1 个嵌套样例](../test/fixtures/bson-corpus.ts)与 11 个边界值写入临时库。Rust 每批读 3 条，`find` 和聚合计数都得到 29。项目内 18 个样例在 AMDM 和 Rust 下都符合预期。 |
| 大文档通过 NSH 的 TSX 子进程接口回传 | 含 9 MiB 字符串的单条结果在 `lines: true` 下触发 `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`，按块接收后读回 9,437,184 字节。[NSH 0.9.0 按行模式上限为 8 MiB](https://github.com/longbridge/nsh/blob/v0.9.0/crates/nsh-core/src/runtime/process.rs#L988-L1011)，[MongoDB 单文档可达 16 MiB](https://www.mongodb.com/docs/manual/reference/limits/#std-label-limit-bson-document-size)。正式实现需按字节分块和控制在途数据，单靠分页不足。此限制属于该接口，Rust 自己读写管道可自行设计分帧。 |

**数字的显示和导出有细微差异。** 在同一批额外样例中，存为 Double 的 `42.0` 在当前 `db.items.find()` 路径返回 `$numberInt: "42"`，Rust 保留 `$numberDouble: "42.0"`。另外，`1e-7`、`1e+25`、`1e-35` 在两端都是 Double，但 Rust 输出展开的小数字符串。要分别检查类型、数值和文本，尤其是复制、导出及编辑后写回。

## 跨平台交付和迁移成本

macOS 使用 [WKWebView](https://github.com/longbridge/nsh/blob/v0.9.0/crates/nsh-platform-macos/src/native.rs#L17)，Windows 依赖 [WebView2 Runtime](https://github.com/longbridge/nsh/blob/v0.9.0/crates/nsh-platform-windows/src/native/web.rs#L1-L40)，Linux 需启用 [WebKitGTK 6.0](https://nsh.dev/docs/linux/)。三端都要实测离线加载、弹层、焦点和大数据传输。

**macOS 最低版本会从 13 升到 14。** 官方 [Rust 应用 CI](https://github.com/longbridge/nsh/blob/v0.9.0/.github/workflows/rust-app.yml#L77-L147) 覆盖三端。[NSH 桌面后端](https://nsh.dev/docs/platforms/)要求 macOS 14+、Windows 10 1809+、Linux GTK 4.14+。若必须保留 [AMDM 当前的 macOS 13 支持](../electron-builder.yml#L25)，这一点会阻止全面切换。

[NSH 打包工具](https://nsh.dev/docs/packaging/)支持 Intel 和 Apple Silicon 的 Mac 应用、Windows Inno Setup 安装包和 Linux AppImage。AppImage 仍依赖系统 GTK，启用 WebView 时还依赖系统 WebKitGTK。纯 Rust 版可接入 [`nsh-updater`](https://nsh.dev/docs/app-updates/)，需要自行提供 HTTP 传输。其 `latest.json` 与 [AMDM 的 Sparkle、NSIS 和 AppImage 更新流程](development.md#update-artifacts)不同，要单独验证已安装版本能否升级到新包。

- **数据库操作。** Rust 驱动提供[游标](https://www.mongodb.com/docs/drivers/rust/current/crud/query/cursor/)、[事务](https://www.mongodb.com/docs/drivers/rust/current/crud/transactions/)、[SCRAM](https://www.mongodb.com/docs/drivers/rust/current/security/authentication/scram/) 和 [TLS](https://www.mongodb.com/docs/drivers/rust/current/security/tls/)。需逐项映射[现有连接参数](../src/main/mongo/uri.ts)，尤其是附加选项和 SSH 转发下的直连。驱动[明确警告](https://docs.rs/mongodb/3.11.0/mongodb/#warning-about-timeouts--cancellation)直接丢弃执行中的 future 可能破坏内部状态。若改用 Rust，要验证停止查询后底层工作确实结束，其他标签页的查询也能继续。
- **连接和凭据。** [SSH](../src/main/ssh/tunnel.ts) 涉及跳板机和主机密钥，[russh](https://docs.rs/russh/latest/russh/client/struct.Handle.html#method.channel_open_direct_tcpip) 有端口转发接口。AMDM [现存密文](../src/main/store/connectionStore.ts)依赖 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)。应在三端分别验证已保存连接的迁移，可用项目已有的[加密备份](../README_CN.md)做跨版本导入测试。
- **文件与 Schema。** 当前 [导入](../src/main/io/importer.ts)和[导出](../src/main/io/exporter.ts)把 Electron 文件对话框与 ExcelJS 等逻辑放在一起。可以先拆出对话框，保留 Node 文件处理。纯 Rust 可评估 [calamine](https://docs.rs/calamine/latest/calamine/) 和 [rust_xlsxwriter](https://docs.rs/rust_xlsxwriter/latest/rust_xlsxwriter/)，需实测大文件、类型映射和中止。[字段统计](../src/main/workers/schema-analysis-core.ts)还依赖 `@mongodb-js/mongodb-schema`，需要独立验证抽样和推断结果。

## 何时值得重新评估

| 触发条件 | 优先验证的方案 | 决策依据 |
| --- | --- | --- |
| 下载体积、安装占用或内存成为实际问题 | 用 NSH WebView 打出包含 Node.js、Mongosh 和前端资源的完整发行包 | 同平台同架构比较签名包下载大小、安装占用，以及空闲和大结果操作期间包含 WebView、Node 等子进程的总内存。根据实测节省量评估三端维护成本 |
| 查询或大数据操作出现可复现的瓶颈 | 在 Electron 中先按[现有基准](../benchmarks/README.md)分段测量。若耗时集中在 BSON 转换或导入导出，再单独试验 Rust 模块 | 固定输入和结果语义，比较用户操作到结果可见的中位数、P95 和峰值内存。局部优化可以独立交付 |
| 原生桌面交互成为产品目标 | 用 NSH 原生控件完成一个真实查询标签，沿用现有 Shell | 比较宽表滚动、视图切换、编辑与中文输入、快捷键、焦点和拖动列。评估桌面与 Web 分别维护的成本 |

全面切换前还需通过两组验证。

1. 同时运行两条查询，取消其中一条，确认另一条仍可翻页。覆盖含写入的多语句、事务、关闭标签和子进程异常退出，核对写入次数以及游标和缓存的释放。
2. 在 macOS、Windows 和 Linux 上验证离线安装、旧版升级、凭据迁移、SSH 和文件导出，并明确是否能接受最低系统版本变化。
