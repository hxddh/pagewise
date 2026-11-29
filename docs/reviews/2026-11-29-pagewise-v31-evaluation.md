# PageWise v30.1.0 评审与 v31 内容评估

*评审基线：`main` `276c44f`（Tag `v30.1.0`，发布于 2026-11-28）。证据口径：**实测**（本环境执行的构建、单测与评测集）、**复现**（临时测试实际跑出错误结果，跑完已删除）、**读代码**（逐行核实到 `file:line`，未实跑）、**上游**（GitHub API 实读）。上一份评审是 [`2026-11-19-pagewise-v25-evaluation.md`](2026-11-19-pagewise-v25-evaluation.md)；v26–v30 没有评审文档。*

---

## 0. 核心判断

1. **本地确定性评测已经到顶，不再能反映真实质量。** 定位 99.6%、篡改数字 100% 抓获、诚实表述 0 误报、证据回写 621/621、检索 Top-3 36/36。但这些评测都用合成的陈述句；审计里找到的误报和漏报，没有一条被现有评测覆盖。
2. **核对链的主要风险已从“放过谎言”变成“冤枉诚实回答”。** 财报的会计负数、合同的修订稿（删除线）这两类本产品主打的文档上，诚实引用会大面积亮黄灯，而且“核对失败”的反馈会在下一轮回传给模型，催它收回正确的说法（§3 R-02、R-03）。
3. **v30 的主打功能“热重载”有一个 P0：** 重编译后画面是新的，但智能体读到的、搜索到的页面文本仍是旧版本（R-01）。v30.1 的修复只清了核对缓存，没清文本。
4. **外部采用信号仍接近零，真实模型的质量从未测过。** `live-eval.yml` 至今运行 0 次，`eval/baselines/` 不存在。每个版本下载 6–8 次，基本是每个安装包各 1 次。
5. **工程纪律在松动。** `srcLines` 从 v24 的 43,058 涨到 52,779（+22.6%），每个版本都重新记录预算，预算不再起约束作用。v25–v30 五天发了六个大版本，违反 `docs/RELEASE.md` 里“最多每周一次”的规则。Codex 审查不是合入门禁（30.1.0 在审查完成前就已合入并发布）。

> [!IMPORTANT]
> **决定（2026-11-29）：不拆版本。** 30.1.1 补丁与“v32 原生 OCR”全部并入 **v31.0.0** 一个版本，具体内容见 §3。两条主线：
> 1. **原生 OCR 彻底接入**：用 `pdf-inspector` 的 PP-OCRv6 + PDFium + 融合管线整体替换 webview 里的 Tesseract.js；把置信度、来源、表格、图片内文字、旋转页处理全部用上。
> 2. **不冤枉诚实的回答**：清掉 §2 的 23 项缺陷（含两个 P0），核对误报清零、漏报补齐，热重载与智能体收口。
>
> 零新功能面、零新工具、零新设置项；`srcLines` 净零（删掉 Tesseract 整条链路来抵消）。
---

## 1. 基线实测（`v30.1.0` `276c44f`）

| 维度 | 手段 | 结果 |
|---|---|---|
| 复杂度预算 | `npm run check:budget` | 全绿：`faces 14`、`tabs 7`、`commands 12`、`scanKnobs 2`、`settingsRows 8`、`copyKeys 557`、`cssLines 6,757`、`srcLines 52,779` |
| 单测 | `npm test` | 175 个文件 / 1,449 个测试全部通过（含 CSS 零死类、i18n 键对齐） |
| 构建与包检 | `npm run build` + `check-bundle.mjs` | 通过；最大 chunk：`pdfjs` 537 kB、`ai-sdk` 506 kB（均为懒加载，冷启动零加载） |
| 依赖安全 | `npm audit` | 0 个漏洞；可小版本升级：`@tauri-apps/*` 2.13、`ai` 7.0.184、`vite` 8.4、`vitest` 5.1.2 |
| 引文定位 | `eval/location.eval.ts` | **99.6%**（1,006/1,010）；`markdownKept` 99.6%；`elided` **96.7%**（门槛 95%，`paper-en` 89.1%、`mpl-2.0` 90.6% 是短板）；篡改误判 0/2,112 |
| 数字核对 | `eval/numbers.eval.ts` | 篡改抓获 130/130；诚实误报 0/172；改写误报 0/30 |
| 蕴含对抗 | `eval/entailment.eval.ts` | 诚实 100% 通过、对抗 100% 抓获（含 v30.1 新增 3 对删除线用例） |
| 证据回写 | `eval/annotate.eval.ts` | 621/621 写入、读回且高亮下文字一致 |
| 检索 | `eval/search.eval.ts` | Top-3 36/36；首条命中 29/36 |
| OCR | `eval/ocr.eval.ts` | 全部门槛通过 |
| Rust | `eval/extract` `cargo test --locked` | 62/62 通过；`two_slot_lru_and_stamp_lock_prevent_split_brain` 在 `main` 上 8 线程并行时 6 次失败 4 次（默认并行度通过） |
| 上游信号 | GitHub API | 0 star / 0 fork / 0 个未关闭 issue；v25–v30.1 每版下载 6–8 次（每个安装包约 1 次）；`live-eval.yml` 运行 **0 次** |

### 1.1 v25 蓝图兑现情况（抽查）

| v25 承诺 | 现状 |
|---|---|
| B-03 `removeFinding` 删除闭环 | 已兑现（`RecordPanel.tsx:551`） |
| B-05 解包 `RetryError.lastError` | 已兑现（`llm-errors.ts:136-137`） |
| Batch 4 欢迎页示例 PDF | 已兑现（`open_sample_document`） |
| B-08 跨页引文定位 | 已兑现（`locateAcrossPages`） |
| Batch 2 录制首份 `eval/baselines/` 真实模型基线 | **未兑现**：目录不存在，`live-eval.yml` 0 次运行 |
| Batch 4 条件式 `tauri-plugin-updater` | **未兑现**：无更新器，用户只能手动重装 |
| 每轮评审 → 下一版本 | **中断**：v26–v30 没有评审文档，B-01…B-14 无逐条核销记录 |

### 1.2 复杂度与节奏趋势

| 版本 | `srcLines` | `cssLines` | `copyKeys` |
|---|---:|---:|---:|
| v24.0.0 | 43,058 | 6,308 | 511 |
| v25.0.0 | 45,004 | 6,310 | 530 |
| v26.0.0 | 47,059 | 6,500 | 539 |
| v27.0.0 | 47,625 | 6,534 | 541 |
| v28.0.0 | 48,979 | 6,538 | 543 |
| v29.0.0 | 51,296 | 6,684 | 557 |
| v30.0.0 | 52,713 | 6,757 | 557 |
| v30.1.0 | 52,779 | 6,757 | 557 |

可见交互面守住了（`faces` 15→14、`settingsRows` 9→8），但代码量每版都涨，且每次都用 `--update` 重新记录预算。v25（11-19）到 v30（11-23）五天六个大版本。

---

## 2. 缺陷清单（已核实）

严重度：P0 = 用户会看到错误或丢失的内容；P1 = 核心功能在常见场景下给出错误结论；P2 = 局部错误或性能浪费。

### 2.1 P0

**R-01 热重载后页面文本仍是旧版本** · 复现 · `src/lib/doc-cache.ts:65-72`、`src/lib/page-text-merge.ts:40-41,58-62`
- `docCache.set` 不管 stamp 是否变化，总把新页面合并进旧缓存。两边都是原生文本时，新文本必须比旧文本长 25% 以上才替换。静默热重载不会移除旧缓存条目，所以 `commitLoadedDocument` 合并进去的是旧条目。
- 后果：LaTeX 把 “40 participants” 改成 “52” 并重编译后，画面显示 52，但智能体读页、全文搜索、Record 仍是 40。页数变少时，旧的多余页面还会残留在 `totalPages` 之外。
- 修法：stamp 变化时直接替换页面，付费的视觉文本只通过新 stamp 的 `loadIndexedPages` 带回；或者在提交重载前先 `docCache.remove`。

**R-06 重新保留已划掉的结论时，新正文在磁盘上丢失** · 复现 · `src/lib/finding-store.ts:465-486`、`src/lib/finding-bodies.ts:112,130`
- 复活路径沿用旧 id 并标记正文待写，但外置正文存储看到 id 已存在就跳过写入，索引里又把正文剥掉。
- 后果：保留回答 B1 → 划掉 → 之后保留陈述、证据、页码都相同但正文为 B2 的回答。内存里是 B2，重启后变回 B1，用户保留的内容静默丢失。
- 修法：复活时从已存集合里删掉该 id，或者外置时按内容比较。

### 2.2 P1：核对可信度

**R-02 修订稿（删除线）页面上，诚实引用几乎都会被判不符** · 复现 · `src/lib/strikethrough-check.ts:75-79,146-153`、`src/lib/agent-tools/reading.ts`
- 读页工具把带 `<s>…</s>` 的页面文本交给模型，于是诚实引用只有三条路，都会出错：
  - 引用包含删除词（`Setup fee: $500 $350 per site`）→ 判为不符 `~~$500~~`；
  - 原样带上标签（`<s>` / `~~`）→ 内联检查直接判为不符，不管陈述说什么；
  - 去掉删除词（`Setup fee: $350 per site`）→ 文本层里仍有删除字形，定位失败，判为“页面上没有这些词”。
- 只有完全避开修订处的引用（`$350 per site`）能通过。回传给模型的反馈还会写“你句子里的 ~~$500~~ 不在原文中”，而句子说的是 $350。
- 修法：只有陈述本身提到了被删的值（数字或词有重叠）才触发删除线检查；定位时再用去掉删除线的页面文本试一次。

**R-03 会计负数与负号让“亏损 / 下降”类诚实陈述被判不符** · 复现 · `src/lib/quantities.ts`（`statedIn` 约 `:470`）、`src/lib/agent-citation-context.ts`
- 30.0 起 `(1,200,000)`、`(5.2%)`、`−5.2%` 被解析为负数，而陈述里的方向词（loss、declined）被忽略。
- 复现：“Operating loss was $1.2 million” 对 `Operating loss ($1,200,000)`、“Revenue declined 5.2%” 对 `(5.2%)`，都返回数字不符。
- 扩散：`buildCitationFeedback` 会在下一轮告诉模型这些引用“没有成立，如果错了请直说”，`note_finding` 同理，两者都在催模型收回正确说法。
- 修法：原文为负、陈述为正且陈述带亏损 / 下降等方向词时，按绝对值匹配。

**R-04 省略号可以藏住否定词，结果仍显示已核实** · 复现 · `src/lib/quote-locate.ts`（`locateElided` 约 `:150-222`）、`src/lib/polarity-check.ts`
- 省略号允许跳过最多 600 个字符，不检查跳过的内容。
- 复现：原文 `The Buyer shall not be required to reimburse the Seller…`，引用 `The Buyer shall … reimburse the Seller…`，陈述“买方必须偿付卖方”。定位结果为 `located`，极性检查返回空，显示绿勾。
- 修法：被省略的文字里有否定或例外词（not、no、never、without、unless、except、不、未、无、非、除）或数字时，降级为不符或待确认。

### 2.3 P1：智能体与热重载生命周期

**R-05 在最后两步内插话（steer），整轮以工具调用结束、没有回答** · 复现（用模拟模型）· `src/lib/agent.ts:286-301,356`
- 插话时 `prepareStep` 把 `runMaxSteps` 加 3，但停止条件 `stepCountIs(n)` 在 `prepareCall` 时已固定，后面改不了。于是第 19 步的“禁止调用工具”保护不再触发，第 20 步模型调用工具后整轮停止。本该多给 2 步来恢复的功能，反而让本来能给出的最终回答变成了无回答。
- 修法：停止条件读可变变量（`({steps}) => steps.length >= runMaxSteps`），或把加步上限钳在固定天花板内。

**R-07 文件监视器用错 stamp 重新布防，可能漏掉一次热重载** · 读代码 · `src-tauri/src/lib.rs:213-219`、`src-tauri/src/file_watch.rs:115-122,184-187`、`src/session/useWorkbench.ts:667-669`
- `open_document_cmd` 用解析完成后重新读的元数据 stamp 布防，不是实际解析的快照 stamp。解析期间落地的重编译会被当作“已看过”，不发事件。前端在非 `ready` 阶段丢弃事件，而 Rust 已推进 `last_stamp`。放弃打开 B 时，监视器仍被切到 B。
- 修法：监视器使用 `cached.stamp`；每次提交或恢复后，前端用已提交的 `doc.stamp` 重新调用 `watch_document_cmd`。

**R-08 热重载失败后，恢复的旧文档处于半拆除状态** · 读代码 · `src/session/useWorkbench.ts`（`wasReload` 块约 `:380-389`、`restorePreviousSession`）
- 加载前就取消了索引、清掉了模型复核和 pdf.js 缓存；失败恢复时只重跑了 OCR。结果：后台索引停了、模型复核消失，pdf.js 读到的是磁盘上的新文件（或损坏的文件），而文本还是旧的。
- 修法：拆除推迟到提交时再做，或者恢复时补跑 `scheduleIndex`、`loadReviews` 并重新固定快照。

### 2.4 P2

| 编号 | 位置 | 问题 | 依据 |
|---|---|---|---|
| R-09 | `src/document/index-queue.ts:549-554,668-691` | 视觉读页结果在重载提交后才返回，被写进新版本并按新 stamp 持久化 | 读代码 |
| R-10 | `src-tauri/src/inspect.rs:1145-1171` | 先读元数据 stamp、后读字节，非原子写入（pdflatex）时缓存键与内容不一致 | 读代码 |
| R-11 | `src/components/DocumentSearch.tsx:58-93` | 后台 OCR / 视觉每更新一页，搜索就重跑并跳回第 1 个命中 | 读代码 |
| R-12 | `src/session/useWorkbench.ts:143` | 静默重载期间 `loadingRef` 被每次渲染重置为 false，排队打开等保护失效 | 读代码 |
| R-13 | `src/session/useWorkbench.ts`（`resumeAt`） | 重编译少一页时，读到末页的用户被跳回第 1 页 | 读代码 |
| R-14 | `src-tauri/src/annotate.rs:446-448` | 已解锁的加密 PDF 导出批注版时不加密，界面无提示 | 读代码 |
| R-15 | `src/lib/strikethrough-check.ts:146-153` | 跨页引文中，第一页任意无关删除词都会导致误判 | 复现 |
| R-16 | `src/lib/agent-steer.ts:68-72` | 运行准备阶段（首次懒加载约 600 KB）插的话被静默丢弃，记录里却显示已送达 | 读代码 |
| R-17 | `src/lib/prune-chat-history.ts:222-228` | 标记 `budgetExceeded` 的读页结果（最多 18k / 50k 字符）永不压缩，长期占用 token | 复现 |
| R-18 | `src/lib/llm-errors.ts:324-327,367-370,385` | 无状态码时按子串匹配 “401” / “429”，“140153 tokens” 被报成密钥无效 | 复现 |
| R-19 | `src/lib/claim-review.ts:70` | 引用词在页内重复时，模型复核看的是第一处，可能把绿芯片判红 | 读代码 |
| R-20 | `src/lib/citation-check.ts:418-421` | 同一引用标记用于两个不同陈述时，汇总只计第一个，隐藏失败的第二个 | 读代码 |
| R-21 | `src/lib/quantities.ts` | `10:00 a.m.` 对 `10 a.m.`、`Q3` 对 “third quarter”、`EUR 1 000` 空格千分位误判 | 复现 |
| R-22 | `src-tauri/src/inspect.rs` 测试 | Rust 测试共享全局 2 槽 PDF 缓存，`two_slot_lru…` 在并行下不稳定 | 实测 |
| R-23 | 流程 | Codex 审查不产生检查项，不是合入或发布门禁 | 实测 |
| R-24 | `src/lib/quote-locate.ts`（阅读顺序几何）、`src/lib/ocr/ocr-result.ts` | `/Rotate` 扫描页上，同样的识别结果定位率比正向页低 2.4 个百分点：跨栏追踪阅读顺序时用的是 PDF 坐标，旋转页上文字不是横排的。**已在 v31 第 3 个 PR 修复**：OCR 文本块带上正立坐标供几何判断使用 | 实测（新增旋转评测发现） |

**审计中已排除的假设**：重载时清理与加载标注的竞态（4 种顺序均未丢失）、生产环境 2 槽 PDF 缓存抖动、文件事件路径不匹配、插话与压缩消息跨步丢失、DeepSeek `reasoning_content` 回放。

**表现稳健的部分**：原子存储与 `store_io.rs`（fsync、目录 fsync、过期临时文件清扫）、文档存储的脏标记与容量上限、聊天持久化串行化、OCR 结果过期保护、Rust 写入授权、`quote-locate` 精确 / 链式 / 跨页匹配、`citations.ts` 解析器、极性检查的保守性、日期 / 单位 / 数词归一化。

---

## 3. v31.0.0 版本内容（单一版本）

一个版本、按下面顺序分 PR 合入 `main`，全部完成后一次发布。每个 PR 合入前 CI 全绿、Codex 审查已完成。

### 3.1 工作流 A：原生 OCR 彻底接入

**目标**：扫描件、混合件、旋转扫描页、表格扫描页、原生页里的截图文字，全部由 Rust 侧的 `pdf-inspector` 视觉管线在本机处理；webview 不再做 OCR。依据见 [原生 OCR 技术验证](2026-11-29-native-ocr-spike.md)（生成语料定位率 87.5% → 98.9%）。

| 编号 | 内容 | 用到的上游能力 | 主要改动位置 |
|---|---|---|---|
| A1 | **Rust OCR 服务**：新增 `src-tauri/src/ocr_native.rs`，从已缓存的快照字节（按 stamp 固定）用 PDFium 渲染页面、PP-OCRv6 识别；后台扫描放到 Rust 线程池（沿用 2 个槽位），按页通过事件把结果推给前端；取消、重载、关闭文档时停止 | `PdfiumRenderer`、`OarOcrEngine`、`run_ocr_pages` | 新 `ocr_native.rs`；`lib.rs` 注册命令；`inspect.rs` 复用 `CachedPdf` |
| A2 | **按页路由**：只识别上游判定需要 OCR 的页（`pages_needing_ocr`，`inspect.rs` 已在读），用户手动“重新识别”时对单页强制执行 | `route_ocr_pages`（Auto / Force） | `ocr_native.rs`；`src/document/index-queue.ts` |
| A3 | **融合成 Markdown**：OCR 页的页面文本改为融合后的 Markdown，带阅读顺序与**表格**；扫描件上的表格进入 `tablePages`，智能体能按表格读扫描件 | `fuse_ocr_pages` | `ocr_native.rs`；`src/lib/doc-cache.ts` 的页面来源 |
| A4 | **原生页里的图片文字**：只对含图片（`figures` 非空）的原生页做一次补充识别，融合时上游会去掉与原生文本重复的块，只追加图片里的文字；截图、扫描插图里的字从此可搜、可引用 | `OcrMode::Force` + 融合去重 | `ocr_native.rs`；`index-queue.ts` 调度（低优先级、可取消） |
| A5 | **引用定位用的文本块**：OCR 文本行按字符数切成词框（相邻词框首尾相接），用渲染变换映射回 PDF 坐标；`/Rotate 90/180/270` 由变换本身处理，前端不再自己算像素到 PDF 的换算 | `RenderedPage` 变换（`pixel_rect_to_pdf_rect`） | `ocr_native.rs`；`src/lib/ocr/ocr-result.ts` 只保留版面排序 |
| A6 | **版面排序修复**：压在栏缝上的窄行（如居中页码）和通栏行一样作为分段线 | — | `src/lib/ocr/ocr-result.ts` 一行判断（验证中已测：PP-OCR 双栏 77.8% → 100%，Tesseract 各项不降） |
| A7 | **置信度进入可信度**：页级 `ocr_confidence` 与行级置信度写入页面来源；低置信度页上的引用一律显示“待确认”（复用现有 `unconfirmed` 状态），不会显示“页面上没有” | `PageProvenance.ocr_confidence` | `src/lib/citation-check.ts`、`finding-anchors.ts`（只读来源，不加新状态） |
| A8 | **本地读不好时交给云端**：上游标记 `hosted_recommended` 的页，正是现有“云端读页”设置为“自动”时应该送去视觉模型的页；替换现在的启发式判断，设置项不变 | `PageProvenance.hosted_recommended` | `index-queue.ts` 的视觉路由 |
| A9 | **框选识别**：在扫描件上框选区域时，Rust 侧以更高分辨率渲染该区域再识别 | `RenderOptions::dpi` + 区域裁剪 | `src/lib/ocr/ocr-region.ts` 改走新命令 |
| A10 | **删除 Tesseract 整条链路**：移除 `tesseract.js`、`@tesseract.js-data/*`、`wasm-feature-detect`（如无他用）、`public/ocr/`（14 MB）、`scripts/copy-ocr-assets.mjs`、`ocr-engine.ts`、`ocr-language.ts`（PP-OCR 中英共用一个模型，不再需要“先英文、再中英”的二次识别和 300 dpi 特判） | — | 上述文件；`ocr-service.ts` 改为调用 Rust 命令 |
| A11 | **缓存换代**：OCR 缓存记录引擎与模型版本；旧的 Tesseract 结果保留可用，后台按页用新引擎替换，替换前不清空 | `ModelIdentity.revision` | `src-tauri/src/ocr_cache.rs`、`ocr-store.ts` |
| A12 | **打包**：三个平台随安装包附带 ONNX Runtime 1.28.0 与 PDFium 动态库（作为 Tauri 资源，按绝对路径加载，避免 Windows 系统目录里旧版 `onnxruntime.dll` 被误加载）和 31 MB 模型（安装即可离线使用，与“完全本地”的承诺一致）；库加载失败时本地 OCR 显示为不可用，并提示可用云端读页 | `ORT_DYLIB_PATH`、`PDFIUM_LIB_PATH` 等效的显式路径；`ModelDownloadPolicy::Offline` | `src-tauri/tauri.conf.json` 资源、`release.yml` 取库与校验步骤、macOS 签名与公证 |
| A13 | **上游**：向 `pdf-inspector` 报告 `ocr-oar` 单独开启无法编译、请求升级 `lopdf`；修复发布前先用 `ocr` 总开关 | — | `src-tauri/Cargo.toml` |
| A14 | **图片文档也走原生 OCR**（补漏）：PageWise 能直接打开 PNG/JPG/TIFF 等图片，现在由 Tesseract 识别（`ocr-service.ts:439`、`index-queue.ts:377`）。PDFium 只处理 PDF，图片要在 Rust 侧直接解码后交给 PP-OCR；否则删掉 Tesseract 后图片文档会失去 OCR | `OarOcrEngine` + `RenderedPage`（自行解码） | `ocr_native.rs`；`ocr-service.ts` 图片分支 |
| A15 | **扫描件上的划词、高亮与导出**（补漏）：OCR 透明文本层（`ocr-text-layer.ts`）、搜索高亮、引用高亮、批注导出都依赖新的文本块坐标，旋转页尤其要验 | — | `ocr-text-layer.ts`；新增扫描件上的 `annotate.eval.ts` 用例（含旋转页） |
| A16 | **加密 PDF**（补漏）：会话内解锁的 PDF 用已解密的快照字节渲染；未解锁时不识别 | `PdfiumRenderer::render_pages` 的密码参数不用 | 单测覆盖已解锁加密件 |
| A17 | **资源与并发上限**（补漏）：限定 ONNX Runtime 线程数，避免后台识别占满 CPU；大文件（>128 MB）时两槽缓存的 256 MB 总上限会在重载期间挤掉被固定的快照，OCR 读快照前要先固定或改为按需重读 | ONNX Runtime 会话线程设置 | `ocr_native.rs`；`inspect.rs` 缓存上限说明 |
| A18 | **命令权限**（补漏）：新增的 Tauri 命令写进 `capabilities/default.json`，并补 `capability-scope` 测试 | — | `src-tauri/capabilities/default.json`、`scripts/capability-scope.test.mjs` |
| A19 | **CI 与测试工具**（补漏）：`eval` 任务需下载并缓存 ONNX Runtime 和模型（校验 SHA-256）才能跑原生 OCR 评测；`perf`、`ui-inventory` 用的浏览器模拟层（`scripts/ui-harness/tauri-mock.mjs`）要模拟新命令 | — | `.github/workflows/ci.yml`、`tauri-mock.mjs` |
| A20 | **清理语言设置与提示词**（补漏）：删除 `OcrLanguageMode`（`auto` / `eng` / `chi_sim+eng`）及迁移旧偏好；智能体提示词里关于 OCR 的一句改为说明“低置信度页的引用会显示待确认”，并核对提示词缓存前缀预算 | — | `src/lib/preferences.ts`、`src/lib/agent.ts` |
| A21 | **许可与文档**（补漏）：新增第三方许可声明（ONNX Runtime MIT、PDFium BSD/Apache、PP-OCR 模型与 oar-ocr Apache-2.0；目前仓库连 pdf.js 的声明都没有，一并补上），随安装包附带；更新 `README.md` 架构图与 `docs/SECURITY.md`（本地识别、模型来源与校验） | — | 新 `THIRD_PARTY_NOTICES.md`、`tauri.conf.json` 资源、`README.md`、`docs/SECURITY.md` |

**A 的验收门**（新的 `eval/ocr.eval.ts`，引擎换成原生，门槛同步提高）。第 3 个 PR 合入后的 Tesseract 基线：生成语料 87.5%（英文 98.6%、中文 88.0%、双栏 90.5%、表格 71.7%）、抓取文档 68.9%、篡改误判 0/1,982、旋转页 90/180/270 均与正向一致（87.5%）：

| 指标 | 现状（Tesseract） | v31 门槛 |
|---|---:|---:|
| 英文正文定位率 | 98.6% | ≥ 98% |
| 中文正文定位率 | 88.0% | **≥ 95%** |
| 双栏定位率 | 90.5% | **≥ 95%** |
| 表格定位率 | 71.7% | **≥ 95%** |
| 生成语料合计 | 87.5% | **≥ 95%** |
| 旋转扫描页（新增 `/Rotate 90/180/270` 语料，中英各一份） | 未测 | **≥ 95%**，且与同内容正向页的定位率差 ≤ 2 个百分点 |
| 扫描件表格还原（新增：融合 Markdown 里的单元格召回） | 不支持 | **≥ 90%** |
| 原生页图片文字（新增：含截图的原生页，图片内引文定位率） | 不支持 | **≥ 85%** |
| 被篡改引文误判为找到 | 0.1% | ≤ 0.5% |
| 每页中位耗时（CI 机器） | 2.3 s | ≤ 2.5 s |
| 三平台安装包增量 | — | 实测记录，目标每平台 ≤ 60 MB |
| 后台识别期间界面响应 | — | 滚动与输入不卡顿（`perf` 任务新增后台 OCR 场景） |

### 3.2 工作流 B：核对可信度（不冤枉诚实的回答）

| 编号 | 内容 | 验收 |
|---|---|---|
| B1 | R-02 修订稿：陈述提到被删的值才触发删除线检查；定位时再用去掉删除线的页面文本试一次；反馈文字不再错报 | 新增评测类别**修订稿诚实引用**（三种引用形态各 ≥ 20 例）诚实误报 **0%**；v30.1 的三组对抗用例仍 100% 抓获 |
| B2 | R-03 会计负数：原文为负、陈述为正且带亏损 / 下降等方向词时按绝对值匹配 | 新增评测类别**财报亏损 / 下降陈述**（≥ 30 例）误报 **0%**；`-3.2%` 写成 `+3.2%` 仍抓获 |
| B3 | R-04 省略号：被省略文字含否定 / 例外词或数字时降级为不符或待确认 | 新增对抗类别**省略号藏否定**（中英各 ≥ 15 例）抓获 **100%**；`elided` 诚实定位率 ≥ 95% |
| B4 | R-15 跨页删除线、R-19 模型复核用 `withClaim` 选中的出处、R-20 汇总按（引用, 陈述）去重、R-21 时间 / 季度 / 空格千分位 | 各自单测；`entailment`、`numbers`、`location` 评测不退化 |
| B5 | **极性检查的覆盖缺口**（补漏）：审计发现不只是省略号——引用从否定词之后开始（`… be required to reimburse`）时同样会显示已核实；`shall not be required to X` 只捕获到 `required`，`pay` 等不足 4 个字母的动词被丢弃 | 新增对抗用例（否定在引用之前、短动词）抓获 100%；诚实改写误报 0% |
| B6 | 省略号引文的两个短板文档（`paper-en` 89.1%、`mpl-2.0` 90.6%）查明原因并修复 | 两份文档 `elided` ≥ 95% |

### 3.3 工作流 C：热重载与文档生命周期

| 编号 | 内容 | 验收 |
|---|---|---|
| C1 | **R-01（P0）** stamp 变化时替换页面文本，不再合并旧文本；付费视觉文本只经新 stamp 的索引带回 | 重编译后 `docCache`、搜索、读页工具 100% 为新文本；页数减少不残留旧页 |
| C2 | R-07 监视器按实际解析的快照 stamp 布防；每次提交或恢复后用已提交的 stamp 重新布防 | 集成测试：解析期间落地的重编译必触发重载 |
| C3 | R-08 重载失败恢复：拆除推迟到提交时；恢复时补跑索引与复核、重新固定快照 | 重载失败后索引、复核、渲染与文本一致 |
| C4 | R-09 视觉 / OCR 结果写回前校验 stamp（A1 的 Rust OCR 结果同样带 stamp）；R-10 读取字节后核对长度与 stamp；R-12 静默重载单独的加载标记；R-13 末页钳位 | 各自单测 |

### 3.4 工作流 D：智能体、记录与阅读器

| 编号 | 内容 | 验收 |
|---|---|---|
| D1 | **R-06（P0）** 复活已划掉的结论时重写外置正文 | 保留 → 划掉 → 以新正文重新保留 → 重启，读回新正文 |
| D2 | 先升级 `ai` 7.0.184 / `@ai-sdk/openai` 4.0.125 / `@ai-sdk/react` 4.0.189，再修 R-05（停止条件改为读可变步数）与 R-16（准备期插话不丢） | 第 18/19 步插话仍产出最终回答；准备期插话送达模型 |
| D3 | R-17 超预算读页结果也压缩；R-18 错误分类按词边界匹配状态码、先判上下文超长 | 单测 |
| D4 | R-11 后台识别更新页面时保持搜索当前命中；R-14 已解锁加密 PDF 导出前提示“导出文件不加密” | 单测；提示文案走现有 i18n 键或复用现有提示组件，不增加设置项 |

### 3.5 工作流 E：组件升级与工程

| 编号 | 内容 |
|---|---|
| E1 | `pdf-inspector` 1.27.1（公式提取改善；A 依赖它）；`vite` 8.4、`vitest` 5.1.2；Tauri 2.13（回归应用地址尾斜杠、CSP、资源加载，以及 A12 的资源路径） |
| E2 | R-22 依赖全局 PDF 缓存的 Rust 测试串行执行；8 线程连跑 10 次全绿（**已在 #173 完成**：测试读写锁，断言缓存状态的测试独占） |
| E3 | R-23 Codex 门禁：合入前与 `release.yml` 发布前确认 Codex 审查已完成且无未解决问题 |
| E4 | **首次真实模型基线**：v31 开工前与发布前各跑一次 `live-eval.yml`（同模型同题集），结果存 `eval/baselines/` |
| E5 | 发布时补 v31 评审文档，逐条核销 R-01…R-23 与 A1…A13 |
| E6 | **核销 v25 遗留缺陷**（补漏）：v26–v30 没有评审文档，v25 的 B-01…B-14 只抽查了 4 项（均已解决）；其余 10 项（长回答压缩、关窗刷盘、读盘放大、离线盘历史、无 Key 排队、导航焦点、导出重复、评测失真等）逐项复核，仍存在的并入本版本 |
| E8 | **检查更新**：发现新版本时引导到 GitHub 下载（详见 §3.10） |
| E7 | 版本号、CHANGELOG、发布说明；`docs/RELEASE.md` 发布前清单补上“三平台安装后本地 OCR 自检” |

### 3.6 PR 顺序

1. **C1 + D1**（两个 P0，先让 `main` 上的数据正确）；同时开始 E6 复核 v25 遗留缺陷，结果决定是否追加条目。
2. E1 依赖升级 + D2。
3. A6 版面修复 + 旋转扫描评测（**已完成**：发现并修复 R-24，Tesseract 基线见 §3.1）。扫描表格、截图原生页、扫描件导出三类评测依赖原生 OCR 的融合输出，随第 4 步一起加入。
4. A1–A5、A7–A9、A11、A14–A18（原生 OCR 接入，含图片文档、加密件、并发上限、命令权限；新旧引擎在同一分支内对比）。
5. A10 删除 Tesseract、A20 清理语言设置 + A12 打包、A19 CI 准备、A21 许可与文档（三平台安装包实测）。
6. B1–B6。
7. C2–C4、D3–D4、E2–E3。
8. E8 检查更新 + E4 真实模型复测 + E5 评审文档 + E7 → 发布 31.0.0。

### 3.7 复杂度预算

| 指标 | v30.1.0 | v31 上限 |
|---|---:|---:|
| `faces` / `tabs` / `commands` / `scanKnobs` / `settingsRows` | 14 / 7 / 12 / 2 / 8 | 不变 |
| `copyKeys` | 557 | ≤ 560（仅新增“本地 OCR 不可用”“导出不加密”等必要提示） |
| `srcLines` | 52,779 | **≤ 52,779**：删除 Tesseract 链路（`ocr-engine.ts`、`ocr-language.ts`、`ocr-service.ts` 中渲染与 worker 管理、`ocr-region.ts` 的视口换算）抵消新增 |
| Agent 工具数 | 不变 | 不变 |

### 3.8 风险

| 风险 | 应对 |
|---|---|
| 安装包变大（每平台约 +45 MB；macOS universal 的 ONNX Runtime 体积未测） | A12 实测；超过 60 MB 时改为模型首次使用下载（上游 `model-download` 已带校验），界面说明一次 |
| macOS 公证附带的动态库、Windows 系统自带旧版 `onnxruntime.dll` | 资源内按绝对路径加载；`release.yml` 增加签名与加载自检 |
| 内存占用（PP-OCR + PDFium）未测 | `perf` 任务记录后台识别峰值内存，设上限 |
| ONNX Runtime 1.28.0 官方下载渠道不稳定（验证中 GitHub 发布页 404） | 固定来源（PyPI 官方 wheel 或 `ort` 的发行清单）并校验 SHA-256，写进 `release.yml` |
| 删除 Tesseract 后没有本地退路 | 库加载失败时提示使用云端读页；A12 的加载自检保证发布包不会出现这种情况 |
| 一个版本内容多、周期长 | 按 §3.6 顺序合入，每个 PR 独立可验证；`main` 始终可发布 |

### 3.9 已决定事项（2026-11-29）

| 事项 | 决定 |
|---|---|
| 自动更新器 | 改为**只检查更新、引导去 GitHub 下载**，见 E8 |
| `lopdf` 0.47 | 等 `pdf-inspector` 上游升级，不自己维护分叉（A13 提交上游请求） |
| 真实模型基线 | 同意：开工前、发布前各手动触发一次 `live-eval.yml`（GitHub Models，仓库自带令牌） |
| 外部采用 | 不在 v31 工程范围，另行讨论 |
| macOS 最低版本（第 5 步中发现） | ONNX Runtime 1.28 没有 Intel macOS 版本，Apple Silicon 版要求 macOS 14。决定：**删除 Tesseract，macOS 只支持 Apple Silicon、macOS 14 及以上**（发布改为 arm64 原生构建，不再出 universal 包） |

### 3.10 E8：检查更新（2026-11-29 调整）

**决定**：只检查更新，下载引导用户去 GitHub Release 页面，不在应用内下载安装。因此不需要签名密钥、更新器插件、`latest.json` 或改动发布流程。

| 部分 | 内容 |
|---|---|
| 检查 | 启动后在后台请求一次 `https://api.github.com/repos/hxddh/pagewise/releases/latest`（CSP 已允许 `https:`），与当前版本比较；只发这一个请求，不带任何文档或个人信息；失败（离线、限流）时不提示 |
| 提示 | 用现有提示组件显示“新版本 X 可用”：“去下载”（`openUrl` 打开该版本的 Release 页面）、“跳过此版本”（记住，不再提示该版本）；附一句 macOS 安装说明链接 |
| 预算 | 不新增面板、设置项、命令；文案键 +2–3 |
| 限制 | 手动安装，macOS 每个新版本仍需执行一次 `xattr`（直到有 Apple 开发者签名公证） |
| 验收 | 模拟一个更高版本号的 Release：启动后出现提示、按钮打开正确页面、跳过后不再出现；离线时无提示、无报错 |

### 3.11 第 4 步实施记录（与计划不同之处，2026-11-29）

第 4 步分三个 PR 合入：4a Rust 引擎（`ocr_native.rs`）、4b 命令与前端接入（Tesseract 仍作退路）、4c 本节内容。实测后有几处与 §3.1 的计划不同：

| 编号 | 计划 | 实际 | 依据 |
|---|---|---|---|
| A1/A2 | Rust 线程池 + 事件推送；按 `pages_needing_ocr` 路由 | 每页一次 `ocr_native_page` 调用，沿用现有前端队列（2 个槽位、取消、按页超时）；哪些页要识别仍由现有 `sparsePages` 决定 | 改动最小，队列、超时、缓存分区已有测试覆盖 |
| A3 | 页面文本改用上游 `fuse_ocr_pages` 的融合 Markdown | **不用上游融合**。`ocrPageFrom` 已把同一行的多个单元格连成一行，现在连续两行以上这样的行直接排成标准 Markdown 表格（加表头分隔行），与上下文分段 | 上游融合在无框扫描表格上把表头和数字串在一起（“本期 上年同期 项目 1,284 1,141 …”），图片页的来源也标错；我们自己的版面已验证过阅读顺序 |
| A4 | 上游 `OcrMode::Force` + 融合去重 | 文档扫描完成后，对有图片的原生页各识别一次，只保留中心落在图片框内、且原生文本里没有的行；以“[Text in figures]”为标题追加到页面文本，词框并入该页的引用定位；结果存在 OCR 缓存文件的 `figures` 分区，每个文件只识别一次 | 同 A3，不依赖上游融合 |
| A7/A8 | 用上游 `ocr_confidence` / `hosted_recommended` | 复用现有阈值 70，但把 PP-OCR 的页级置信度换算到 Tesseract 的刻度（95 → 70）。低于阈值的页：“自动”云端读页会送去视觉模型（A8，原逻辑），页上的引用若与回答不符显示“待确认”而不是“不符”（A7，新增） | PP-OCR 很自信：干净页 97–99.8；故意劣化（模糊、28% 分辨率、JPEG 质量 5）后多数页仍逐字读对，每 12 个字错 1 个时均值才降到 90–92。直接用 70 永远不会触发 |
| A9 | 新命令 | `ocr_native_page` 增加可选 `region` 参数：400 dpi 渲染、按区域裁剪（留 4 像素边、变换精确）后单独识别；失败时退回整页识别结果里的词 | 少一个命令，复用快照固定与引擎锁 |
| A18 | 新命令写进 `capabilities/default.json` | **不需要**：应用自己的命令不受 capability 管控（现有的 `extract_region_cmd` 等都不在其中） | 核对 `capabilities/default.json` |

**4c 实测**（`eval/ocr-native.eval.ts`，新增扫描表格结构指标并设门槛）：

| 指标 | Tesseract | PP-OCRv6（4c 前） | PP-OCRv6（4c） | 门槛 |
|---|---:|---:|---:|---:|
| 扫描表格排成 Markdown 表格（6 页） | 16.7% | 0% | **83.3%** | ≥ 80% |
| 表格单元格落在表格单元格里（124 格） | 5.6% | 0% | **62.1%** | ≥ 60% |
| 没有表格的页被排成表格（20 页） | 2 | 0 | 2 | ≤ 2（两份合同的签字栏，左右并排，本就是两栏表） |
| 引文定位率（生成语料） | 87.5% | 98.9% | 98.9% | 不变 |

与 §3.1 的“单元格召回 ≥ 90%”还有差距：`paper-en` 第 3 页的窄表单元格间距小于一个字高，被当成同一行；部分单元格被拆分或合并。原生页图片文字的评测语料（含截图的原生页）尚未加入，和原生 OCR 评测进 CI（A19）一起在第 5 步完成。

### 3.12 第 5 步实施记录（2026-11-29）

| 编号 | 实际 |
|---|---|
| A10 | 删除 `tesseract.js`、两个语言模型包、`wasm-feature-detect`、`public/ocr/`、`copy-ocr-assets.mjs`、`ocr-audit.mjs`、`ocr-engine.ts`、`ocr-language.ts`。`ocr-service.ts` 只走原生引擎：一个槽位（Rust 侧只有一个引擎），读者的请求排在后台扫描前面；引擎不可用时 `ocrEnabled()` 为假，扫描件交给云端读页 |
| A20 | 删除 `ocrLanguage` 偏好与 `resolveOcrLanguages`；旧偏好里的该字段读取时被忽略。所有页面统一 300 dpi（实测与 200 dpi 速度相同，中文小字更稳） |
| A12 | 新 `scripts/fetch-ocr-runtime.mjs`（`npm run ocr:fetch`，由 `beforeBuildCommand` / `beforeDevCommand` 调用）：ONNX Runtime 1.28.0 取自微软 PyPI wheel（GitHub 发布页无 1.28 资源），PDFium chromium/7988，模型取自 oar-ocr v0.7.0，全部按 SHA-256 固定；各库的许可文件一并取出。`tauri.<os>.conf.json` 只打包需要的文件为 `ocr/`。Windows 另带 VC++ 运行库（`onnxruntime.dll` 依赖 `MSVCP140*.dll`，干净的 Windows 没有）。`release.yml` 增加“运行时是否在包里”的检查。本机实测 Linux `.deb` 内容正确（`/usr/lib/PageWise/ocr/…`） |
| 安装包增量 | 运行时压缩后约 32–38 MB（Linux 34、Windows 32、macOS 33，xz），减去 Tesseract 约 10 MB；低于 60 MB 上限 |
| A19 | CI `rust` 任务先取运行时，`cargo test` 带 `PAGEWISE_OCR_ASSETS`，原生 OCR 测试不再跳过；`eval` 任务取运行时并用 `eval/ocr-native` 读语料。`ocr.eval.ts` 改为原生引擎并提高门槛（见 `eval/README.md`），`ocr-native.eval.ts` 并入。浏览器模拟层模拟 `ocr_native_status` / `ocr_native_page`，`perf` 的扫描件文本层场景继续有效 |
| 图片文字 | 新增 Rust 端到端测试：带文字层的页面嵌一张文字截图，提取器报告的图片框里正好是 OCR 读出的截图文字，页面自己的那行在框外（`words_in_a_picture_land_inside_its_figure_box`） |
| A21 | 新 `THIRD_PARTY_NOTICES.md`（含 Apache-2.0 全文），与 `ocr/licenses/` 一起装进安装包；更新 `README.md` 架构与 `docs/SECURITY.md`、`docs/RELEASE.md` |
| Tauri 2.13 | **暂缓**：Tauri 2.13 改用 gtk-rs 0.19，而最新的 `tauri-plugin-dialog` 2.8.4 仍经 `rfd` 0.17 依赖 gtk 0.18，Cargo 无法同时链接两份 GTK。等对话框插件跟进后再升 |

**实测**（`eval/ocr.eval.ts`，300 dpi，原生引擎）：英文 98.1%、中文 98.9%、双栏 100%、表格 98.4%、生成语料 98.8%、抓取文档 86.7%、篡改误判 1/1,982、扫描表格排成表格 83.3%、单元格 64.5%、旋转 90/180/270 与正向相同（98.8%）。`srcLines` 52,564，回到 v30 预算（52,779）以下并按新值记录。

---

## 4. 底层组件：新版本与新能力（2026-11-29 盘点）

依据：npm registry、crates.io API、`pdf-inspector` 1.27.1 与 `lopdf` 0.47.0 源码包、各项目 GitHub 发布说明。

### 4.1 版本对照

| 组件 | 当前 | 最新 | 结论 |
|---|---|---|---|
| `pdf-inspector`（Rust，提取核心） | 1.27.0 | **1.27.1**（11-24） | 建议升级：只改了 TeX 公式字形解码（补全 OML/OMS 字形表、`\mapsto`、识别字体是否带 ToUnicode），直接改善框选公式转 LaTeX |
| `lopdf`（Rust，元数据与批注写入） | 0.45.0 | **0.47.0**（11-04） | **暂缓**：`pdf-inspector` 1.27.1 仍依赖 0.45，单独升级会同时编进两个版本 |
| `tauri` / `@tauri-apps/api` / `@tauri-apps/cli` | 2.12.7 / 2.12.5 / 2.12.6 | **2.13.0**（11-28） | 可升，收益小：新功能多为移动端、托盘、多配置文件；MSRV 升到 1.92；macOS/Linux 应用地址变为带尾斜杠的 `tauri://localhost/`，需回归测试 |
| `ai` / `@ai-sdk/openai` / `@ai-sdk/react` | 7.0.179 / 4.0.122 / 4.0.183 | 7.0.184 / 4.0.125 / 4.0.189 | **建议升级**：7.0.181 修了插话（steer）时的运行结束上报，并新增结果字段 `stoppedBy`，与 R-05 直接相关 |
| `vite` / `vitest` | 8.3.8 / 5.1.1 | 8.4.0 / 5.1.2 | 小版本，随手升 |
| `pdfjs-dist`、`tesseract.js`、`react`、`zod`、`typescript`、`radix-ui` | — | 已是最新 | 无需动作 |
| `tauri-plugin-updater`（未使用） | — | 2.14.1 | 已成熟：minisign 签名、安装前校验包内容、三大桌面平台均支持；需要更新器时可直接采用 |

### 4.2 `lopdf` 0.46/0.47 里与 PageWise 相关的变化（等上游跟进）

- **健壮性**：一批针对恶意构造 PDF 的崩溃与溢出修复（谓词参数、xref 对象号、过滤器数量上限、对象流里的解压上限），以及**默认限制解压大小**（#656）。PageWise 打开的都是不可信文件，这些修复有实际价值；但默认解压上限也可能让超大合法流读取失败，升级时要用评测语料回归。
- **行为变化**：`get_toc` 改为按文本字符串解码书签标题（#620）、`get_page_resources` 返回继承的资源（#654）、加密文件按清洗后的密码推导密钥（#586）。分别涉及本仓库的书签、批注写入与会话解锁路径。
- **建议**：向 `pdf-inspector` 上游提出升级 `lopdf` 的请求；它跟进后，两边一起升，并跑全部评测与 `annotate.eval.ts`。

### 4.3 `pdf-inspector` 已有、PageWise 尚未使用的能力

| 能力 | 说明 | 对 PageWise 的价值 | 代价 |
|---|---|---|---|
| **原生 OCR 管线**（`ocr-oar` + `render-pdfium`） | PDFium 渲染页面，PP-OCRv6 Small（ONNX Runtime，CPU）识别，`route_ocr_pages` 只处理需要 OCR 的页 | 替换 webview 里的 Tesseract.js；PP-OCR 对中文识别通常明显强于 Tesseract；版面重建交给上游，不再维护 `ocr-result.ts` 里的自写逻辑（v30.1 的旋转页问题就出在这里） | 每个平台要打包 ONNX Runtime 动态库（约 15–25 MB）和 PDFium（约 5 MB）；模型约 31 MB；三平台打包与签名复杂度上升 |
| **OCR 与原生文本融合**（`fuse_ocr_pages`） | OCR 结果映射回 PDF 坐标，走与原生文本相同的阅读顺序、表格与 Markdown 管线；每页标记 `Native` / `Ocr` / `Fused` 来源和置信度 | 混合扫描件（部分页是图片）得到一致的 Markdown 与表格；置信度可直接用于“待确认”状态 | 同上 |
| **校验式模型缓存**（`model-cache` / `model-download`） | 固定清单、SHA-256 与大小校验、原子安装、可完全离线 | 模型可以首次使用时下载，安装包不变大 | 首次下载要联网，需要用户知情；与“完全本地”的定位需要在界面上说清楚 |
| **显示坐标系**（`PositionFrame::Display`） | 位置直接用渲染后的页面坐标，`/Rotate` 已处理 | 可简化 `inspect.rs` 里为旋转页做的坐标换算 | 低；需改动坐标相关测试 |

**技术验证已完成**（[`2026-11-29-native-ocr-spike.md`](2026-11-29-native-ocr-spike.md)）：同一批图片、同一套打分下，PP-OCRv6 生成语料定位率 87.5% → **98.9%**（中文正文 88.0% → 98.9%、表格 71.7% → 98.4%、双栏 90.5% → 100%，后者需配合下面的修复），真实文档 68.6% → 86.4%，速度相当、误报相同；代价是每个平台约多 40 MB。**决定**：原生 OCR 全部能力并入 v31（§3.1 工作流 A），包括 PDFium 渲染、按页路由、融合 Markdown、原生页图片文字、置信度与云端交接。

### 4.4 纳入 v31 的升级（已并入 §3）

1. `pdf-inspector` 1.27.1（补丁，公式提取改善）。
2. `ai` 7.0.184 / `@ai-sdk/openai` 4.0.125 / `@ai-sdk/react` 4.0.189：先升级，再复现 R-05、R-16，确认哪些已被上游修复，剩下的再自己修。
3. `vite` 8.4、`vitest` 5.1.2。
4. Tauri 2.13：可放在 v31 末尾单独一个 PR，重点回归应用地址变化（尾斜杠）、CSP 与资源加载。
5. `ocrPageFrom` 栏缝分段修复（来自原生 OCR 验证）：压在栏缝上的窄行（如居中页码）与通栏行一样作为分段线。Tesseract 全部 OCR 门槛不降，单测全过。
