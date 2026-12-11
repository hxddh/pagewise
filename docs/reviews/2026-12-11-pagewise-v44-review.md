# PageWise v44 评估：依赖、打磨与 agent native

*来源标注：**实测**（在这个容器里跑出来的）、**读代码**（基于 43.0.0 `fbc033b`）、**未验证**。§0 结论，§1 依赖，§2 review，§3 agent native，§4 本轮做了什么，§5 不做的，§6 核验记录。*

## 0. 结论

1. **依赖几乎没有可升的，但有一个隐患必须堵上。** npm 只有 4 个补丁/小版本，Rust 直接依赖除了被 pdf-inspector 锁住的三个之外全是最新，PDFium chromium/8206 与 pdf.js 6.5.438 都是最新。隐患是 `ureq = "3.5.2"` 是 caret 约束，周一 Dependabot 的分组 PR 会把 43.0 明确拒绝过的 ureq 3.6（强制 aws-lc-rs，每个安装包 +2 MB）带回来。本轮固定为 `~3.5.2` 并在 Dependabot 里忽略 `>=3.6`。
2. **review 没有 P0，但有四个 P1，都在引用核对里：与原文相反的说法会被标成「已核对」并进 Record。** 禁止性措辞识别窄（"will not" / "cannot" / "Neither party may" / "in no event" 都漏）、否定只查一个方向、盈利写成亏损不报、正文里年份和利率周期被换掉不报。本轮全部修复，每条都配了「正确说法仍须通过」的反例测试；在评估语料上误报仍是 0。
3. **agent native：单文档内已经到位，缺口在「助手看不全、改不了自己的东西」和「替模型做判断的正则」。** 助手只能看到约 2,000 字的 Record、不能撤回自己写错的条目；「文档里没有」靠中英文正则猜；推理强度按模型名猜；读者的检查清单不保存。本轮全部补上，工具数仍是 6。
4. **对外部 agent 开放（MCP 桥）设计了、没有做。** 这是 agent native 评分里唯一的 F，但它新开一块安全面；所有者决定本轮不做（§3.4、§5）。

## 1. 依赖（实测，2026-12-11）

| 组件 | 现状 | 最新 | 结论 |
| --- | --- | --- | --- |
| `@ai-sdk/openai-compatible` / `@ai-sdk/react` | 3.0.103 / 4.0.199 | 3.0.104 / 4.0.200 | 升（补丁） |
| `jsdom` / `playwright` | 31.0.1 / 1.65.2 | 31.1.0 / 1.66.0 | 升（CI 自己装浏览器） |
| ai、@ai-sdk/openai、react、pdfjs-dist、vite、vitest、typescript、@tauri-apps/* | — | 已是最新稳定版 | 不动；更新的只有 beta / rc / Tauri 3 alpha |
| `oxc-transform-react` | 0.156 | 0.158 | 等：`@vitejs/plugin-react` 6.3.1 的 peer 范围只到 0.156 |
| `ureq` | 3.5.2 | 3.6.0 | **固定 3.5.x**：3.6 让 aws-lc-rs 成为必选，+2 MB |
| `lopdf` / `oar-ocr` / `ort` | 0.45 / 0.9 / rc.13 | 0.48 / 0.11.2 / rc.15 | 等：pdf-inspector 1.27.2（仍是最新，`main` 也未解锁）锁住它们 |
| 其余 Rust 直接依赖 | — | 最新 | `cargo update` 刷新 143 个间接依赖，无 aws-lc |
| ONNX Runtime | 1.28 | 1.32 | 等：需在 CI 里按哈希固定、对 `eval/ocr.eval.ts` 做一次 spike；收益未验证 |
| GitHub Actions | checkout v5 等 | checkout v7、setup-node v7、upload-artifact v7、download-artifact v8… | 交给 Dependabot 的分组 PR 由 CI 验证；artifact 两个的发布说明没读到（api.github.com 被代理拦），**未验证** |

**新能力怎么用（逐项判断）：**

- AI SDK 7.1 的 `toolApproval`：唯一写入的工具 `record` 已有门槛且可撤销，不需要。`toolSearch` / code mode：只有 6 个工具，不需要。消息汇总 / 分组 helper 作用于 `ModelMessage[]`，而 `history-window.ts` 用的是 `UIMessage[]`，不适用。
- `@ai-sdk/mcp`（MCP 客户端）：webview 没有 stdio，HTTP 需要放宽 CSP，并且会把文档文字发给第三方服务器，违背本地优先。不用。
- React 19.3 `<ViewTransition>`：需要 Safari 18，macOS 14 最低版本只有 Safari 17（**未验证**）。不用。
- Tauri 2.12 起透明窗口不再需要 `macos-private-api`：去掉它有利于将来公证，但窗口材质需要在 macOS 真机确认。**放到有真机时。**
- `tauri-plugin-deep-link`（`pagewise://open?path=…&page=N`）：是另一种对外开放的入口，随 §3.4 一起不做。

## 2. Review（v43.0.0）

`npm run ui:inventory` 26 项全过、运行时 0 错误（实测）。以下按优先级，均有探针测试或界面实测为证。

### P1 引用核对放过与原文相反的说法

都在 `evaluateClaimAgainstPassage`（`src/lib/citation-check.ts`）。答案的引用标记和 Record 的入库门槛都用它，所以错的说法既显示为已核对、也能进 Record。

1. 禁止性措辞：`PROHIBITIVE_PREDICATE_RE` 只认 "must/may/shall not" 和 "is prohibited"。
2. 否定单向：只查「原文否定、说法没否定」，不查「说法加了原文没有的否定」。
3. 盈利 / 亏损：只查原文亏损、说法写成盈利（`statedAsLoss`），反方向不查。
4. 年份与周期：年份只在表格里核；"per month" 与 "per year" 不区分。

### P2

- 引用写法 `〔page 12 "…"〕`、`〔第12页 "…"〕` 不识别，也不算格式错误，修复步骤不触发。
- 角色互换只认义务动词、只在同一语言内。
- 不一致原因截断（"$5bn" 报成 "$5"）。
- Record 门槛每次在定位缓存里留一个 `draft-…` 条目。
- 搜索不折叠重音（naïve / café / Société），连字符复合词不通；词干不一致（supplied / shipped / leasing / using）。
- 对话导出不写核对状态，页码用物理页而非印刷页码。
- 不一致弹窗标题说两遍「请核对页面」且颜色与标记不一致；「2 quote(s)」不用复数键；修复没改任何东西时灰色提示一直留着。
- `/Encrypt` 字节扫描漏掉 `/Encr#79pt` 这种名字转义写法（**未验证**；真实生成器不这么写，风险低）。本轮未改，记在这里。

### 能力缺口（不是缺陷）

多文档对话、版本对比、长文档的后台分段任务、跨文档的 Record / 矩阵、跨文档证据汇编、一份答案的未核对句子清单。前三项是历次评估都提到的「天花板」，本轮不动。

## 3. Agent native

### 3.1 评分

| 原则 | 评分 | 说明 |
| --- | --- | --- |
| 对等 | B+ | 见 3.2 |
| 粒度 | A- | 6 个正交工具；仍有几处策略写在代码里（3.3） |
| 可组合 | B+ | playbook 是 TS 字面量、Draft 把 60 条拼进提示 |
| 涌现能力 | A- | |
| 随时间改进 | C+ | 每份文档的状态完整，跨文档没有 |
| 共享工作区 / 界面反映 | A | |
| 完成信号 | B | |
| 其他 agent 可用 | F | 没有任何对外接口 |

### 3.2 对等缺口（读代码）

- **助手看不全自己的 Record**：只注入约 2,000 字（`RECORD_CHAR_BUDGET`），`search in:["record"]` 不带查询时返回空，提示里写着「还有 N 条未显示」却没有办法列出。
- **助手不能撤回自己写错的条目**，只能写一条替换。
- 有意不给的仍然成立：写读者的标注、确认 Record、导出（需要 Rust 端保存授权）、打开别的文档、改设置、提高扫描和花费上限。

### 3.3 写死在代码里的判断

- `REFUSAL_ANSWER_RE` 用中英文正则判断「这是不是一个『文档里没有』的回答」，其他语言会被误判为缺引用而多跑一轮修复。
- `resolveReasoning` 仍按模型名里的 `pro` / `opus` 猜推理强度。
- 扫描页数默认值两处不一致（`index-queue.ts` 20、偏好 10）。
- 读者自定义检查清单 `useState("")`，关掉就没了；playbook 内容是代码。

步数、token、扫描页数这些是花费上限，不是策略，留在代码里是对的。

### 3.4 对外部 agent 开放（设计，未实施）

- 文字提取、OCR、授权、文档库索引在 Rust；引用和数字核对约 4.9k 行在 webview 的 TypeScript 里（在 `eval/` 下已能跑在 Node 里）。
- 推荐形态：外部 agent 以 `--mcp` 启动 app 二进制，连到正在运行的 app 的仅限当前用户的 Unix socket / 命名管道；Rust 做连接校验、授权和原生确认对话框，把调用转给 webview，webview 用 `@modelcontextprotocol/server` 2.5.0（只依赖 zod）包住现有工具代码。一个真相来源，外部 agent 的 `show` 会在读者窗口里高亮。
- 不选 localhost HTTP（对所有本机进程和浏览器页面开端口）；不选纯 Rust（`rmcp` 3.13.0 成熟，但核对逻辑要重写一份）。
- 安全模型：默认关闭；每个客户端首次连接需原生确认；只能访问已授权文档；第一版只读 + `verify_citation` + `show`；外部调用永不花读者的 API key。
- 代价：约 500 行 Rust + 400 行 TS、设置多一行、约 12 条文案、一个按需加载的 npm 依赖。风险：single-instance 插件吞掉 `--mcp`、Windows 命名管道权限、macOS 签名提示（**未验证**）。

所有者决定本轮不做（2026-12-11）。将来要做时从这里开始。

## 4. 本轮做了什么

| 项 | 文件 | 测试 |
| --- | --- | --- |
| ureq 固定 3.5.x、Dependabot 忽略 ≥3.6、锁文件刷新、4 个 npm 补丁 | `src-tauri/Cargo.toml`、`.github/dependabot.yml` | clippy `-D warnings` 干净；cargo test 178 通过 |
| P1 1–4、P2 引用写法 / 截断 / 缓存泄漏 / 跨语言与所有权的角色互换 | `citation-check.ts`、`quantities.ts`、`citations.ts`、`finding-anchors.ts`、`finding-gate.ts` | `verification-v44.test.ts` 24 个，每个「flags」组旁有「passes」组 |
| 重音折叠、连字符复合词、词干 | `document-search.ts`、`ranked-search.ts` | 搜索评估 32/32 找到、26/32 排第一，前后不变 |
| 对话导出带核对状态和印刷页码；弹窗文案与颜色；复数；空修复的提示 | `export-markdown.ts`、`trust-text.ts`、`MessageContent.tsx`、`CitationChip.tsx` | 新增导出与组件测试 |
| 助手列出整个 Record；撤回自己的条目 | `tools/search.ts`、`tools/record.ts`、`finding-store.ts`、`agent-record-context.ts` | `finding-tools.test.ts` |
| `〔—〕` 由模型声明「文档里没有」 | `citations.ts`、`run-citation-check.ts`、`remark-citations.ts`、`Markdown.tsx` | `not-in-document.test.ts` |
| 推理强度只看 catalog；扫描页数一个默认值 | `llm.ts`、`scan-defaults.ts` | `openai-responses.test.ts`、`preferences.test.ts` |
| 保存检查清单；playbook 成为数据；Draft from Record 成为短提示 | `saved-checklists.ts`、`playbooks.json`、`PlaybookBar.tsx` | `saved-checklists.test.ts`、`PlaybookBar.test.tsx` |

一个设计取舍：Draft from Record 原来由面板代码过滤掉未核实的条目；现在助手自己列出 Record、看得到每条的可信度，并被告知只把已确认或已定位的条目当事实写。它写出的引用仍然在本地核对。这让 Draft 和助手的其他工作方式一致。

## 5. 不做的

- MCP 桥 / deep link（所有者决定，§3.4）。
- `@ai-sdk/mcp` 客户端、`toolApproval`、`toolSearch`、`<ViewTransition>`（§1）。
- 去掉 `macos-private-api`、ONNX Runtime 1.32（需要真机或 CI spike）。
- **带例外或条件的禁止不判**（Codex 在 #229 上连续三次指出误报：「Assignment is restricted」、「recognised at delivery」、「except the Supplier」）：判断说法是否保留了条件，靠措辞猜总会漏掉某种写法，而误报比漏报伤害大。所以「No party may assign without consent」上的「Either party may assign」是已知漏报；无条件的禁止照常判，「restricted / 须经同意」这类限制性说法和「at delivery」这类时点说法视为一致。同一段话里对一方允许、对另一方禁止同一动作（「The Supplier may disclose…, but the Customer cannot」）时也不判——说法指的是哪一方靠措辞读不准；裸年份（2024）不再当作盈亏金额比较（Codex 第四、五次指出）。之后又补了：同一动作对另一对象成立时不判；「in 2023 dollars」「按2023年不变价格」是价格基期，不当作数字的年份；「negative $5 million」「为负」算亏损；数字前后各有不同年份时（批准年 vs 投资年）不判年份；否认拥有（「owns no IP」）不算角色互换。
- 「Assignment is prohibited」对「Either party may assign」：名词主语 + prohibited 不在动词否定检查的形状里；跨语言的所有权互换：宾语无法跨语言匹配而不冒误报风险。
- 多文档、版本对比、长文档后台任务（§2 能力缺口）。

## 6. 核验记录

- `npx vitest run`：262 个文件、1981 个测试全部通过（实测）。
- `npm run eval`：拉取语料后全部通过。数字评估：正确说法被标 0/172、改写说法被标 0/30、改动的数字抓到 134/134，与 `main` 相同（实测，两边同一份语料）。
- `npm run build` + `check-bundle`：冷启动 527.6 KiB / 580 KiB（实测）。
- `cargo clippy --all-targets --locked -- -D warnings` 干净；`cargo test` 178 通过、0 失败（实测，Linux）。
- 复杂度预算：`srcLines` 59,393 → 60,226（+833），`cssLines` 6,908 → 6,932（+24），`copyKeys` 584 → 590（+6），理由见 PR。
