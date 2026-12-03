# 35.0 方向评估：用依赖已有的能力，换掉手写的

*2026-12-03。基线 34.0.0（main `e6db0d0`，tag `v34.0.0`，三平台产物已发布）。*

*来源标注：**实测**（在这个容器里跑出来的）、**读代码**（文件:行）、**上游资料**（changelog / 源码 / `.d.ts`，标版本）、**未验证**。§0 结论，§1 现状，§2 依赖评估，§3 35.0 提案，§4 验收，§5 不做的，§6 风险，§7 依赖表，§8 核验记录。*

---

## 0. 结论

1. **先发 34.0.1，再谈 35.0。** 34.0.0 带出去两个回归，都已复现或由上游确认（§1.2）：
   - **DeepSeek（思考模式）在读者中途纠偏、或引文自检纠偏之后，当前回合的工具调用步骤丢掉 `reasoning_content`**（实测复现）。代码自己的注释写着 DeepSeek 要求这个字段，所以这一步大概率返回 400。根因是 `src/lib/llm.ts:170` 还在找 v33 之前的纠偏包装文本，而 v33 起纠偏是一条普通 user 消息。
   - **macOS 上窗口每次启动高一个标题栏**：v34 的 Overlay 标题栏碰上 `tauri-plugin-window-state` 2.5.0 的已知缺陷，2.5.1 修复（上游 changelog）。2.5.1 需要 tauri 2.13，所以要整组升级。
   - 顺手一行：Windows 上 F5 / Ctrl+R 会重载 WebView2，丢掉内存里的会话；tauri 2.13 的 `browser_accelerator_keys(false)` 关掉它（上游源码）。
2. **35.0 的主题：减法的第二种做法——不是删功能，是删"依赖已经替我们做了的"手写代码。** 34.0 之后产品面已经收敛（12 个面），但结构重量长回来了：`pdf.ts` 1,840 行、`PreviewPane.tsx` 1,258 行、`useWorkbench.ts` 1,043 行；渲染期写 ref 约 45 处；3 个手写浮层（右键菜单、两种悬停卡）。这些在我们已经安装的版本里都有原生替代（§2）。
3. **依赖几乎都是最新的，真正的增量很小。** 除了 tauri 2.13 一组和若干补丁版本，`ai` 7.0.184→7.0.188、`pdfjs-dist`、`react`、`zod`、`typescript` 都已是最新或只差补丁。所以"新版本能力"的主要来源是**已安装版本里我们没用上的能力**，而不是升级本身。
4. **值得用、而且能"充分"用的（按价值排序）**：
   - **AI SDK 的停止原因**（`finishReason` / `stoppedBy`）：回答被 8,000 token 上限截断时，今天是静默的（读代码：全仓无 `finishReason`）。这是读者看得见的缺陷，不是重构。
   - **lopdf 的增量保存**（`IncrementalDocument`，已在 0.45 里）：证据 PDF 不再整文件重写，**签名文件导出后签名仍对原修订有效**，写入量与改动成正比。`annotate.rs:10-12` 自己写着"整文件重写使签名失效"。
   - **React `useEffectEvent`**：去掉约 45 处渲染期写 ref，让已经开着的 React Compiler 真正能优化这些组件。
   - **Radix `ContextMenu` / `HoverCard`**：替换 v34 手写的右键菜单和两张手写悬停卡，键盘、类型前进、触摸长按、定时器与滚动处理全部交给原语。
   - **pdf.js 只渲染区域**（`getViewport` 偏移 + `render({transform})`）：图形截取与悬停小图不再先画整页再裁剪。
   - **OCR 前修复零面积 `/BBox`**（`pdf_inspector::widen_degenerate_form_bboxes_mem`）：这类页现在渲染成空白，OCR 读不到字。
5. **核查推翻了三个想当然的前提**，写在这里免得下一轮再走一遍：
   - "工具结果直接带图，就能删掉 `look.ts` 的图片旁路"——**不能**。PageWise 所有提供商都走 Chat Completions，`@ai-sdk/openai` 的 chat 转换器把图片型工具结果序列化成 JSON 字符串；只有 Responses API 才转成图片（上游 dist 4.0.128）。
   - "pdf.js 的批注编辑器 + `saveDocument` 能替代 Rust 导出"——**不能**。编辑器离不开 pdf.js 的 UI 管理器和 DOM 层，直接写存储是未公开格式。
   - "Tauri 没有隐藏标题的配置，只能在 setup 里建窗口"——**半对**。运行时 setter 在 2.13 仍然没有，但窗口配置的 `titleBarStyle` / `hiddenTitle` 从 2.0 就有。保留现在的 builder 写法是对的（平台配置会整体替换 `windows` 数组），但 `lib.rs:610-612` 的注释要改。
6. **目标数字（35.0 可验收）**：面 ≤ 12（不增）；tab 7、命令 10、扫描旋钮 2、设置行 7、文案键 ≤ 506（不增）；渲染期写 ref **约 45 → 0**；手写 `<button>` **20 → ≤ 17**；非测试源码**净减**（下限：−600 行）；`npm run perf` 各项不退步。§4。

---

## 1. 现状（34.0.0）

### 1.1 计数（实测，`npm run check:budget`）

| 面 | tab | 命令 | 扫描旋钮 | 设置行 | 文案键 | CSS 行 | 源码行 |
|---|---|---|---|---|---|---|---|
| 12 | 7 | 10 | 2 | 7 | 506 | 6,422 | 50,556 |

测试：前端 235 个文件 / 1,620 条（实测）；eval 13 通过 3 跳过（需 `npm run eval:fetch`）；`cargo test` eval/extract 80 条。

### 1.2 34.0.0 的回归（34.0.1 修）

| # | 症状 | 证据 | 修法 | 大小 |
|---|---|---|---|---|
| R1 | DeepSeek 思考模式：中途纠偏或引文自检后，当前回合工具调用步骤缺 `reasoning_content`，大概率 400 | **实测复现**：同一请求，无纠偏时 `reasoning_content="chain-1"`，追加一条纠偏 user 消息后为 `undefined`。根因 `llm.ts:170` | 回合起点按"最后一条**非纠偏** user 消息"判定：用 SDK 的 steering 标记或 transport 记下的本轮起点，而不是匹配旧包装文本；加回归测试 | ~20 行 |
| R2 | macOS 窗口每次启动高一个标题栏 | 上游：window-state 2.5.1 changelog「Fixed windows using `titleBarStyle: Overlay` on macOS growing by the title bar height」；PageWise 2.5.0 用 `inner_size()` 保存（registry 源码 `lib.rs:249,323`） | tauri 2.13 + window-state 2.5.1 + dialog 2.9.0 + JS api / CLI 2.13 整组升级 | 版本号 |
| R3 | Windows：F5 / Ctrl+R 重载页面丢掉内存会话；Ctrl+P 打印 webview | 上游：tauri 2.13 `browser_accelerator_keys`（`webview_window.rs:1191`）；读代码：`src/` 不拦这些键 | `create_main_window` 里 `#[cfg(windows)] .browser_accelerator_keys(false)` | 1 行 |

按 `docs/RELEASE.md`：R1 和 R3 都不丢数据，按规矩可以攒到每周发版；但 R1 让一个主流提供商在一条核心路径上报错，R2 每次启动都可见，**建议立即 34.0.1**。

### 1.3 结构重量（实测）

- 最大的前端文件：`pdf.ts` 1,840、`PreviewPane.tsx` 1,258（v34 +97）、`useWorkbench.ts` 1,043、`App.tsx` 950、`index-queue.ts` 885、`useDocAgent.ts` 737。
- 渲染期写 ref：约 45 处 / 14 个文件（`useWorkbench.ts:139-248`、`PageScroller.tsx:158-437`、`usePdfViewer.ts:74-81`、`useDocAgent.ts:156,236,237`、`useChatSend.ts:62,64`、`ChatPanel.tsx:149,152` 等）。`vite.config.ts:14` 已开 `react({ compiler: true })`，渲染期写 ref 违反规则，编译器会跳过这些组件（**未验证**：来自 React 文档的行为描述，没有量）。
- 手写浮层：`CanvasContextMenu.tsx`（v34），`CitationChip.tsx:118-195`、`LinkLayer.tsx:225-260` 两张悬停卡（各自的 portal、定时器、滚动监听）。
- 模块级缓存 63 个（`new Map`/`new Set` 顶层声明，粗计）。

### 1.4 门禁本身的问题（实测）

- **perf `answer.p95` 会抖**：34.0.0 的 main CI 一次 33.3ms（预算 25），重跑通过；本地三次都是 16.8。流式期间的帧样本少，两帧掉帧就推高 p95。门要么加样本，要么改用 `over50` 计数，否则它会再次挡住发版。
- **`npm run ui:shots` 在 33.0.0 基线上就坏了**：等待 Record tab 超时（v34 核实时在基线 worktree 复现）。
- **macOS 专属的 v34 改动没有人在真机上看过**：Overlay 标题栏、原生菜单栏（菜单文案只有英文）。

---

## 2. 依赖评估

方法：`npm outdated`、crates.io API、PyPI；最新版用 `npm pack` / `.crate` 下载到 scratchpad 只读 changelog 与 `.d.ts`，不执行。三个栈分别核对到 PageWise 的调用点。GitHub 被代理挡住，所以 PDFium 最新 tag 与 ONNX Runtime release notes 未核实。

### 2.1 AI SDK（`ai` 7.0.184 → 7.0.188，`@ai-sdk/openai` 4.0.125 → 4.0.128，`@ai-sdk/react` 4.0.189 → 4.0.193）

**升级增量**：无破坏性变更。7.0.187 起流重试改为指数退避并遵守重试头、可被中止打断——会改变 `STREAM_RETRIES = 1` 的等待行为（是否计入 `AGENT_TIMEOUT.totalMs` **未验证**）。`@ai-sdk/react` 每个版本**精确钉住** `ai` 版本，两者必须一起升，否则装出两份 `ai`、`UIMessage`/`ChatTransport` 类型对不上。

**值得用**：

| 能力 | 版本 | 在 PageWise 里替换/带来什么 | 净效果 | 风险 |
|---|---|---|---|---|
| 步骤的 `finishReason` / `stoppedBy` / `performance` | 7.0.0 / 7.0.149 / 7.0.181 | `message-metadata.ts:185-245` 手写计时；截断无人知（`agent.ts:159` 8,000 上限） | 截断时答案下说一句"回答在长度上限处被截断"，复用现有 Continue/Regenerate；推理 token、缓存写入 token 也记下 | 低 |
| steering `interrupt: true` | 7.0.177 | `agent-steering.ts:52` `steer(trimmed)` | 模型还没出字时纠偏，取消这次调用、带着纠偏重做这一步 | 被取消的调用仍可能计费且不计入用量；重做的步骤不受停止条件约束——要加护栏 |
| OpenAI 滚动缓存断点 + `promptCacheKey` | openai 4.x | `systemMessageFor`（`agent.ts:193-199`）里 `openrouter`/`anthropic` 键对 chat 转换器无效，是死代码 | 删死代码；在 `prepareStep` 给最新 user/工具结果打断点；收益用已记录的 `cachedInputTokens` 量 | 低；收益未验证 |
| `pruneMessages({ reasoning: 'all' })` | 6.0.0（7.0.112/7.0.123 修复） | `history-window.ts:64-88` `stripReasoningParts` | −22 行 | 低 |

**不用**（一句理由）：工具结果带图（chat 转换器字符串化，见 §0.5）；SDK 压缩替代 `compact-run-messages.ts`（只按条数丢，PageWise 要 token 预算与缓存稳定）；OpenAI 服务端压缩（仅 Responses API）；原生 PDF 输入（绕过页工具、引文与读预算）；结构化输出、工具输入流、`needsApproval`、`toModelOutput`、提供商执行的工具、MCP 客户端、`DirectChatTransport`、可恢复流、遥测（应用有无遥测原则）；只把 OpenAI 换到 Responses API（多一条分支，也删不掉图片旁路）；`@ai-sdk/deepseek`（能替 ~190 行 shim，但 OpenRouter 的 `deepseek/*` 和自定义 DeepSeek 仍要 shim，新增一个包只换来一半）。

### 2.2 渲染与界面（`pdfjs-dist` 6.5.438、`react` 19.3.1、`radix-ui` 1.8.1、`zod` 4.6.7 均为最新）

**值得用**：

| 能力 | 来源 | 替换/带来 | 净效果 | 风险 |
|---|---|---|---|---|
| `useEffectEvent` | React 19.2+（`@types/react/index.d.ts:1798`） | §1.3 约 45 处渲染期写 ref | ref 管线消失；编译器能优化 `PageScroller`、`useWorkbench` 等 | 低-中：只能在 effect 里调，传给子组件或事件处理器读的 ref 要保留 |
| `<Activity mode="hidden">` | React 19.2+ | `ChatPanel.tsx:265-282` 切 tab 卸载另一半（滚动与 Record 状态丢失）；v34 关闭栏时卸载 `ChatPanel` | 保留 DOM 与状态，隐藏期 effect 拆除、更新降为空闲优先级——保住 v34"不逐 token 重渲染"的收益，又不丢状态 | 低-中：隐藏子树 props 变了仍会渲染，需量流式成本 |
| Radix `ContextMenu` | radix-ui 1.8.1 | `CanvasContextMenu.tsx` + `AnchoredMenu.tsx:40-90` 手写方向键 | 类型前进、子菜单、触摸长按；少一个手写锚点 | 低 |
| Radix `HoverCard` | radix-ui 1.8.1 | `CitationChip.tsx`、`LinkLayer.tsx` 两张手写卡 | 删两套定时器/portal/滚动监听；键盘可达 | 低-中：v34 的段落小图要接上 |
| 只渲染区域 | pdf.js（`api.d.ts:1511,1544`） | `pdf.ts:1593-1660` 先画整页再 `drawImage` 裁剪（服务 `read-figure.ts:66`、`page-peek.ts:56`） | 画布内存与耗时约按 页面积/区域面积 缩小 | 低 |
| 渲染 worker | pdf.js 6.x（`rendererSrc`/`rendererPorts`） | 主线程栅格化 | 可能的大收益 | **中-高**：`paintPage` 读回画布做位图缓存与裁剪，交给 worker 的画布都不允许；只做带开关的 spike，用 `npm run perf` 判 |

**次要**：Radix `Toast` 替 `ToastViewport.tsx`（悬停暂停、F8、滑动关闭）；`<ViewTransition>` 驱动 Record 进出动画（需 Safari 18+）；`getAttachments` 让助手看到 PDF 内嵌的数据文件；标签 PDF 的图片替代文本——在 Rust 已有的结构树遍历里取（`inspect.rs:~1036`），不走 pdf.js。

**已用 / 不用**：`TextLayer`、大纲与目的地、页标签、`getAnnotations`、wasm 解码器/ICC/cMaps、`annotationStorage` 隐藏烘焙批注——都已用。批注编辑器 + `saveDocument`、`extractPages`、`getStructTree`（Rust 已做）、`includeMarkedContent`（Rust 已保留 mcid）、查找控制器（搜索在 Rust）、`getFieldObjects`、`use()`/`useOptimistic`/`useActionState`（状态在 `useChat`）、`z.toJSONSchema`（SDK 已转换，`compact-schema.ts` 只剥两项）、Radix `Tabs`/`Menubar`——不用。

**工具链**：TS 7 原生编译器已在用，`tsconfig` 目标可从 ES2020 提到 ES2022（与 safari15 目标一致）；Vite 8 已用 Rolldown 分组，余下的大块是懒加载的 pdfjs，调高告警阈值即可；Vitest 5：把 node 与 jsdom 拆成两个 project、node 那组 `isolate: false`，是测试提速的杠杆（**未验证**）。补丁升级：lucide-react 1.86、vite 8.4.1、playwright 1.65.2、oxc-transform-react 0.158（承载 React Compiler，升后全量测试 + perf）、jsdom 31（大版本，单独验证）。

### 2.3 原生栈（tauri 2.12.7 → 2.13.0、lopdf 0.45 → 0.47、pdf-inspector 1.27.1 最新、ONNX Runtime 1.28 → 1.32）

**tauri 2.13 一组**（Rust ≥ 1.92；dialog 2.9 / window-state 2.5.1 要求 Rust 1.94，CI 用 stable）：主要是修复——R2；wry 0.57.1/0.57.2 修 macOS 拖文件 panic、Windows 260+ 字符路径拖放；wry 0.58.2 修 macOS 自定义协议与 IPC 的内存泄漏；tao 0.37.3 修 macOS 打开面板作为 sheet 时的死锁；tao 0.38 修 Windows IME 打开时 `WM_PAINT` panic（聊天框中文输入）。破坏性变更只影响直接用 `DispatcherMainThreadContext` 的代码，PageWise 没有。**安全注意**：2.13 的 deb/rpm 在开了 `protocol-asset` 时附带一个直读 `asset://` 音视频的 GStreamer 插件，绕过 `assetProtocol.scope`；PageWise 的 CSP 没有 `media-src`，所以被 `default-src 'self'` 挡住——**永远不要把 `asset:` 加进 `media-src`**。若只想先止血：`cargo update -p wry -p tao` 在 2.12.7 上就能拿到 wry 0.57.4 / tao 0.37.3。

**lopdf**：`IncrementalDocument` 在 0.45 里已有，**增量保存不需要升级**。0.47 新增 `revision_count()`、`get_page_annotations_mut`、`force_reconstruct`、畸形 PDF 防护（过滤链、对象 ID、对象流上限）。但 pdf-inspector 1.27.1 钉着 lopdf 0.45，单独升会编进两份 lopdf（与 `Cargo.toml:34-38` 的去重说明冲突）——**等 pdf-inspector 升**。

**OCR**：pdf-inspector 的 ONNX 会话写死 CPU（`vision/oar.rs:504-509`），没有执行提供者的钩子，CoreML 需要上游改；DirectML 最新 1.24.4，比现用的 1.28 还旧，不做。可做的：OCR 前 BBox 修复（§0.4）；PP-OCRv6 Medium/Tiny 模型不需 fork（`OarOcrEngine::from_models` 接受任意路径，oar-ocr-core 0.9.2 已认识），先用 `eval/ocr-native` 量再决定；ONNX Runtime 1.32 的动态库按 C API 向后兼容应能加载，收益**未验证**；1.28 已有 win_arm64 / linux aarch64 包，Windows-on-ARM 的 OCR 不依赖升级。

**已用 / 不用**：`tauri::ipc::Response` 已用于 PDF 字节（`lib.rs:448,493`）；但 `(*arc_bytes).clone()` 每次复制整份缓存 PDF（`lib.rs:464,470,479`）——这是 PageWise 自己的代码，35.0 顺手改。2.13 新的 `PredefinedMenuItem::zoom_in/...` 驱动的是 webview 缩放，不是我们的 PDF 缩放，不用。pdf-inspector 内置 OCR 流水线、表格结构识别（要外部模型）、`ProcessMode::Analyze`——不用。`ocr` feature 带进了模型下载栈（ureq、rustls），而模型是离线加载的；`ocr-oar` 单独在 1.27.1 编不过——值得向上游提。

---

## 3. 35.0 提案

### 3.1 目标句

**"35.0 不加面，不加设置，不加工具；它把依赖已经做好的事交还给依赖，把省下来的力气花在读者看得见的三件事上：截断会说、签名会留、空白页能读。"**

### 3.2 包与顺序

| 包 | 内容 | 依据 | 性质 |
|---|---|---|---|
| **P0 = 34.0.1** | R1 DeepSeek 回合起点；R2 tauri 2.13 一组；R3 Windows 浏览器快捷键；`lib.rs:610-612` 注释更正 | §1.2 | 修复，立即 |
| **P1 读者看得见的** | ① `finishReason`/`stoppedBy`：截断时答案下一句话 + 现有 Regenerate；② 证据 PDF 增量保存（签名保留、写入按改动计；先补对象流 / xref 流 / 已有 `pagewise-` 批注的往返测试）；③ OCR 前 BBox 修复 | §2.1、§2.3 | 行为 |
| **P2 原生化减法** | ① `useEffectEvent` 清掉渲染期写 ref；② Radix `ContextMenu` 替 `CanvasContextMenu`，Radix `HoverCard` 替两张手写卡；③ `<Activity>` 保住 Chat/Record 与栏状态（先量）；④ 区域渲染；⑤ `pruneMessages` 替 `stripReasoningParts`、删 `systemMessageFor` 死键、`arc_bytes` 去复制 | §2.1、§2.2、§2.3 | 净减 |
| **P3 门禁** | perf `answer.p95` 改测法（加样本或 `over50`）；修 `ui:shots`；Vitest 分 project；macOS 真机清单（Overlay、菜单、本地 OCR） | §1.4 | 基础设施 |
| **P4 spike（不承诺交付）** | pdf.js 渲染 worker（带开关，`npm run perf` 判）；PP-OCRv6 Medium（`eval/ocr-native` 判）；steering `interrupt`（加重做护栏后再评） | §2.1-2.3 | 测量 |

顺序：P0 → P1 与 P2 并行 → P3 → P4 只出数据。P2 的每一项都应该让 `srcLines` 下降；哪一项不降，就不做。

### 3.3 一个需要你决定的问题：应用内更新

不在提案里，因为它与 v31 的决定相反（`src/lib/update-check.ts` 头注：不做应用内安装，"应用不持有签名密钥"，见 v31 评估 §3.10）。重新摆出来，是因为：

- **代价真实存在**：`docs/RELEASE.md` 记着"没有更新器，macOS 每个版本一次 `xattr`"；README 第 73 行是读者每次升级都要跑的命令。
- **v31 的理由有一处不准**：Tauri 更新器的私钥只放在 CI secret 里，应用里只有**公钥**；并且由应用自己下载的更新包不带 quarantine 标记，所以它恰好消掉每版一次的 `xattr`（**未验证**：需 macOS 真机确认）。
- **它的成本**：新增 `tauri-plugin-updater`（一个新包）、一个 CI secret、release.yml 生成签名的更新清单；界面上**不新增面**——复用现有的更新提示 toast，把"下载"换成"安装并重启"。

如果你认为"每次升级都要开终端"比"新增一个包"更糟，它应进 35.0 的 P1；否则保持 v31 的决定。

---

## 4. 验收（全是计数与命令）

| 指标 | 34.0.0 | 35.0 目标 | 怎么量 |
|---|---|---|---|
| 面 / tab / 命令 / 扫描旋钮 / 设置行 | 12 / 7 / 10 / 2 / 7 | 不增 | `npm run check:budget` |
| 文案键 | 506 | ≤ 506（截断提示若需新键，用删除抵消） | 同上 |
| 非测试源码行 | 50,556 | ≤ 49,950（净减 ≥ 600） | 同上 |
| 渲染期写 ref | ~45 | 0（effect/事件外读取的保留并注明） | `rg` 计数，写进脚本 |
| 手写 `<button>` | 20 | ≤ 17 | `npm run check:buttons` |
| perf | 34.0.0 本地值 | 不退步；`answer.p95` 门不再抖 | `npm run perf` ×3，CI 三次连续绿 |
| 截断提示 | 无 | 截断答案 100% 显示 | 单测：mock `finishReason: "length"` |
| 签名 PDF 导出 | 签名失效 | 原修订签名仍有效 | `eval/extract` 加签名样本，校验 `/ByteRange` 覆盖的字节不变 |
| 空白 BBox 页 OCR | 读不到 | 读到 | `eval/ocr-native` 加样本 |
| DeepSeek 纠偏后 | 缺 `reasoning_content` | 保留 | 本评估的复现用例转为回归测试 |

---

## 5. 不做的（及理由）

- **多文档 / 跨文档提问**：v19 已撤，理由不变。
- **Responses API 迁移**：只为 OpenAI 一家多一条分支，删不掉任何东西。
- **pdf.js 批注编辑器替代 lopdf 导出**：见 §0.5。
- **CoreML / DirectML 加速**：前者要上游改 pdf-inspector，后者版本比现用的旧。向上游提 issue，不在 35.0 做。
- **单独升 lopdf 0.47**：会编进两份 lopdf；等 pdf-inspector。
- **`@ai-sdk/deepseek`**：只覆盖一半入口，shim 仍要留。

---

## 6. 风险

| 风险 | 缓解 |
|---|---|
| `useEffectEvent` 误用在事件处理器里读的 ref 上 | 逐处判断；编译器的 lint 打开；行为测试不改 |
| `<Activity>` 隐藏子树在流式时仍重渲染 | 先在 perf 的 answer 场景量；不达标就只用于 Chat/Record tab |
| 增量保存与已有 `pagewise-` 批注的替换 | 先写往返测试（对象流、xref 流、加密源、二次导出），再改实现 |
| tauri 2.13 的 Linux 依赖变化（gtk 0.19 / webkit2gtk 3） | CI 的 `rust` 与 release 的 ubuntu-22.04 构建先跑一次 |
| HoverCard 替换后 v34 的段落小图行为变化 | 保留 `CitationChip.peek.test.tsx`，只换容器 |

---

## 7. 依赖表（2026-12-03 核对）

| 依赖 | 现用 | 最新 | 结论 |
|---|---|---|---|
| ai / @ai-sdk/openai / @ai-sdk/react | 7.0.184 / 4.0.125 / 4.0.189 | 7.0.188 / 4.0.128 / 4.0.193 | 一起升；用 finishReason、pruneMessages、缓存断点 |
| pdfjs-dist | 6.5.438 | 同 | 区域渲染；worker 只做 spike |
| react / react-dom | 19.3.1 | 同 | useEffectEvent、Activity |
| radix-ui | 1.8.1 | 同 | ContextMenu、HoverCard（Toast 次要） |
| zod | 4.6.7 | 同 | 不变 |
| typescript / vite / vitest | 7.0.2 / 8.4.0 / 5.1.2 | 7.0.2 / 8.4.1 / 5.1.2 | 补丁；Vitest 分 project |
| lucide-react / playwright / jsdom / oxc-transform-react | 1.77 / 1.64 / 30.1.3 / 0.152 | 1.86 / 1.65.2 / 31.0.1 / 0.158 | 补丁；jsdom、oxc 单独验证 |
| tauri（+ api / cli） | 2.12.7 | 2.13.0 | 34.0.1 升（修 R2，带 R3 的 API） |
| tauri-plugin-dialog / window-state | 2.8.4 / 2.5.0 | 2.9.0 / 2.5.1 | 随 2.13 一起 |
| tauri-plugin-opener / single-instance | 2.7.3 / 2.5.5 | 同 | 不变 |
| pdf-inspector | 1.27.1 | 同 | 用 BBox 修复；向上游提 CPU 写死、`ocr` feature 依赖过重 |
| lopdf | 0.45 | 0.47.0 | 用已有的增量保存；版本等 pdf-inspector |
| image / rayon / keyring | 0.25.6（锁 0.25.10）/ 1.12 / 4.2.0 | 0.25.10 / 1.12 / 4.2.0 | 清单下限提到 0.25.10 |
| ONNX Runtime | 1.28.0 | 1.32.0（PyPI） | 收益未验证，先量 |
| PDFium（bblanchon） | chromium/7988 | 未核实（GitHub 被挡） | — |

---

## 8. 核验记录

### 实测（本次）
- `npm outdated`、crates.io API（tauri 2.13.0 发布于 2026-11-28 等）。
- **R1 复现**：临时测试调用 `providerFetch`（deepseek，thinking 开），同一对话无纠偏 → `reasoning_content="chain-1"`；末尾追加一条纠偏 user 消息 → `undefined`。测试已删除，未提交。
- 计数：`check:budget`、最大文件行数、渲染期写 ref 粗计、模块级缓存粗计、`finishReason` 全仓 0 处。
- 34.0.0 发版过程中的 perf 抖动（CI 33.3 / 本地 16.8 ×3）与 `ui:shots` 在 33.0.0 基线上同样超时。

### 读代码 / 上游资料
- AI SDK：`npm pack` 最新三包与 provider-utils、deepseek、openai-compatible，读 changelog、`.d.ts`、chat 转换器 dist。
- 原生：下载 tauri 2.13.0、window-state 2.5.1、dialog 2.9.0、lopdf 0.47.0 等 `.crate` 只读；registry 里的已装版本源码。
- 前端：`node_modules` 里的类型定义与导出（pdfjs-dist、react、radix-ui、zod）。

### 未验证
- R1 的 400 是按代码注释与 DeepSeek 文档推断，未打真实 API。
- React Compiler 跳过渲染期写 ref 的组件：文档描述，未量。
- `answer.p95` 抖动的根因（样本数）是推断。
- 更新器下载的包不带 quarantine：需 macOS 真机。
- ONNX Runtime 1.32 / PP-OCRv6 Medium 的收益；PDFium 最新 tag。
- macOS 上 v34 的 Overlay 标题栏与菜单栏外观（无真机）。
