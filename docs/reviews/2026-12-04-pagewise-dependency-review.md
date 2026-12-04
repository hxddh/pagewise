# 依赖评估：35.0.0 之后的新版本，以及可以深度利用的能力

*2026-12-04。基线 35.0.0（main `4c539d2`，tag `v35.0.0`）。距 35.0.0 发布一天，所以这一轮以"变了什么"为主，并把 v35 评估里留下的待测项尽量测掉。*

*来源标注：**实测**（在这个容器里跑出来的）、**读代码**（文件:行）、**上游资料**（changelog / 包内源码，标版本）、**未验证**。*

---

## 0. 结论

1. **最重要的发现不在新版本里，而在已安装的 `@ai-sdk/openai` 里：当前一代 OpenAI 模型在 PageWise 里要么用不了，要么推理被悄悄关掉。**（实测，§2.1）
   - PageWise 所有提供商都走 Chat Completions（`src/lib/llm.ts:406` `client.chat(modelId)`），智能体每一步都带函数工具。
   - SDK 的模型目录记着：一批新模型在 Chat Completions 上**不能同时用函数工具和推理**（`chatFunctionToolsWithReasoning: false`）。遇到这种模型，SDK 要么把推理强制改成 `"none"`，要么在模型不支持 `"none"` 时直接拒绝请求。
   - **被拒绝（智能体完全不能用）**：`gpt-6.2-astra`、`gpt-6.2-sol`、`gpt-6-astra`、`gpt-6.1-sol`。实测报错：`function tools with gpt-6.2-astra in the Chat Completions API; use the Responses API instead`。
   - **推理被强制关闭（只留一条 PageWise 不显示的警告）**：`gpt-5.6` 及其 luna/sol/terra、`gpt-5.5`、`gpt-5.4` 系列、`gpt-6-luna`、`gpt-6-sol`、`gpt-6.1-terra`，共 11 个。实测：设置推理 "high"，发出去的是 `reasoning_effort: "none"`。PageWise 自己的缓存断点代码就是为 `gpt-5.6+` 写的（`src/lib/agent.ts:175`），说明这是在用的模型。
   - **同一批模型在 PageWise 的能力表里也落到了兜底值**：`gpt-6.2-astra` 被判为不能看图、不能推理、上下文 32,768（实测），读取预算因此只有正常的一小部分，图片 `look` 也被关掉。
   - **结论**：v35 评估里"Responses API 迁移：不做（只多一条分支）"的判断需要推翻。**对 `openai` 提供商改走 Responses API**，并用 SDK 新导出的 `openaiModelCapabilities()` 判断能力，是下一个大版本最值得做的一件事。

2. **`pdf-inspector` 1.27.2（昨天发布）修了一个对 PageWise 实际有影响的缺陷：表单字段里的中文值读不出来。**（实测，§2.2）
   - PageWise 有意让已填写的表单值进入助手读的页面文本（`src-tauri/src/inspect.rs:3163` 的测试）。
   - 非 ASCII 的表单值几乎都以 UTF-16BE 存储。1.27.1 把它当原始字节解码；在 PageWise 里这个值**整个消失**。用同一份文件实测：1.27.1 页面文本只有 `Contract form`；1.27.2 是 `金额: 合同金额 1,500元`。
   - 升级只动一个依赖号，**建议尽快升**。

3. **其余新版本都是安全的小升级，已逐个实测**：`ai` 7.1.0 / `@ai-sdk/openai` 4.0.129 / `@ai-sdk/react` 4.0.195（PageWise 用到的 API 全部还在；修了"重新生成时状态同步切到 submitted"），`lucide-react` 1.87，以及 v35 留下的 `jsdom` 31、`oxc-transform-react` 0.156（**不是** 0.158，见 §2.3 的更正）、`playwright` 1.65.2（1,627 条测试、构建、`ui:inventory` 18/18 全过）。

4. **仍然卡在上游、本轮不能做的**：`lopdf` 0.47 和 `oar-ocr` 0.11（`pdf-inspector` 1.27.2 仍钉 `lopdf 0.45`、`oar-ocr 0.9.1`、`ort =2.0.0-rc.13`）；ONNX Runtime 1.32 的收益**没测成**（§2.4：在这里直接加载从 PyPI 下载、未固定哈希的原生库被拒绝，应放到 CI 里按哈希固定后测）。

---

## 1. 新版本一览（2026-12-04 核对）

| 依赖 | 35.0.0 | 最新 | 变化 | 结论 |
|---|---|---|---|---|
| ai | 7.0.188 | **7.1.0** | 7.0.x 各项能力的汇总发布；1 个补丁：重新生成时状态同步切到 submitted | 升（实测兼容） |
| @ai-sdk/openai | 4.0.128 | 4.0.129 | 导出模型能力查询 `openaiModelCapabilities()` | 升，并用它（§2.1） |
| @ai-sdk/react | 4.0.193 | 4.0.195 | 跟随 ai 7.1.0（精确钉版本，必须一起升） | 升 |
| lucide-react | 1.86.0 | 1.87.0 | 图标 | 升 |
| jsdom（dev） | 30.1.3 | 31.0.1 | 大版本 | 升（实测 1,627 条全过） |
| oxc-transform-react（dev，承载 React Compiler） | 0.152 | 0.158 | `@vitejs/plugin-react` 6.3.1（最新）的对等依赖要求 `<0.157.0` | 升到 **0.156**（§2.3 更正） |
| playwright（dev） | 1.64 | 1.65.2 | — | 升（实测 `ui:inventory` 18/18；CI 自装匹配的 Chromium，`ci.yml:233`） |
| **pdf-inspector** | 1.27.1 | **1.27.2** | 唯一源码改动：表单字段名和值按 PDF 文本字符串解码（UTF-16BE） | **尽快升**（§2.2） |
| tauri 及插件、lopdf、image、rayon、keyring、pdfjs-dist、react、radix-ui、zod、vite、typescript | — | 无新版 | — | 不变 |
| oar-ocr / oar-ocr-core | 0.9.2（经 pdf-inspector） | 0.11.2 | — | 等 pdf-inspector 升 |
| lopdf | 0.45 | 0.47.0 | — | 等 pdf-inspector 升（1.27.2 仍钉 0.45） |
| ONNX Runtime | 1.28.0 | 1.32.0（PyPI） | — | 收益未测（§2.4） |

---

## 2. 逐项

### 2.1 OpenAI：Chat Completions 已经装不下当前的模型

**复现**（临时测试，已删除）：用已安装的 `@ai-sdk/openai`，以存根代替网络，带一个函数工具、推理 "high" 发请求：

| 模型 | 结果 |
|---|---|
| `gpt-6.2-astra` | 抛出 `UnsupportedFunctionalityError`：…use the Responses API instead |
| `gpt-5.6` | 发出 `reasoning_effort: "none"`，只有一条 `reasoning` 兼容性警告 |
| `gpt-4.1` | 发出 `reasoning_effort: "high"`，无警告 |

**机制**（读代码，`node_modules/@ai-sdk/openai/dist/index.js:3918-3919`）：模型在目录里标为 `chatFunctionToolsWithReasoning: false` 且请求带函数工具时，若该模型的推理档位里没有 `"none"` 就抛错，有就改成 `"none"` 并记警告。按目录统计，51 个 chat 模型不受影响，4 个被拒绝，11 个推理被关。

**PageWise 这一侧还叠了一层**：能力表（`src/lib/model-capabilities.ts`）的 OpenAI 行停在 gpt-4o / o4-mini 一代，`modelContextTokens` 只认识到 `gpt-5`（第 198 行），`gpt-6*` 全部落到 32,768 和"不能看图"。实测 `gpt-6.2-astra`：vision=false、thinking=false、ctx=32768。

**建议（下一个大版本的头号项）**：

1. **`openai` 提供商改走 Responses API**（`client.responses(id)`），其他提供商（OpenRouter、DeepSeek、Ollama、自定义）照旧走 Chat Completions。理由：
   - 唯一让当前 OpenAI 模型同时带工具和推理的路径（SDK 报错信息本身就这么说）。
   - 顺带得到：工具结果直接带图片（`look` 的图片旁路对 OpenAI 可以不走；其他提供商仍需要，所以旁路代码保留）、OpenAI 服务端的上下文压缩和缓存选项。
   - **必须同时做的**：`store: false`（Responses API 默认把对话存在服务端，PageWise 的原则是不外传）；关掉存储后，跨步骤的推理要靠 `include: ["reasoning.encrypted_content"]` 传回（是否由 SDK 自动处理**未验证**，实现时先测）。
   - `llm.ts` 里针对 Chat Completions 请求体的改写（DeepSeek 推理回放、OpenRouter 缓存、Ollama `num_ctx`）都不涉及 `openai`，不受影响。
2. **能力判断改用 `openaiModelCapabilities(id)`**（4.0.129 新导出）：对 `openai` 提供商，看图、工具、推理档位、提示缓存选项都从 SDK 目录读，跟着 SDK 升级自动更新；表里只保留目录没有的东西（上下文窗口大小、其他提供商）。`agent.ts:175` 手写的 `gpt-5.6+` 缓存断点正则可以换成目录里的 `promptCache.options`。
3. **上下文窗口**：目录不给窗口大小，`modelContextTokens` 至少补上 `gpt-6`（以及按目录判定为已文档化的 OpenAI 模型不该落到 32k）。
4. **把 SDK 警告显示出来**：这次推理被关只体现在一条警告里，PageWise 没有任何地方读它。至少在开发版里把 `compatibility` / `unsupported` 警告记下来，避免下一次又是静默降级。

**风险**：中。测试里大量假设 Chat Completions 请求体；Responses 的流式事件、用量字段、缓存命中字段都不同，需要过一遍 `message-metadata.ts` 和流式契约测试。建议先做带开关的实现，用真实 OpenAI 账号跑一轮（这里没有 API key，**端到端未验证**）。

### 2.2 pdf-inspector 1.27.2：表单里的中文值

- **上游改动**（读源码对比）：`src/extractor/links.rs` 里表单字段名 `/T` 和值 `/V`（文本、选择）由 `String::from_utf8_lossy` 改为 `decode_pdf_text_string`；附带一条 UTF-16BE 的单元测试。没有别的源码改动；依赖版本不变。
- **对 PageWise 的影响**（实测）：用 lopdf 生成一页带表单控件的 PDF，字段名 `金额`、值 `合同金额 1,500元`，均为 UTF-16BE，走 PageWise 自己的 `open_document`：
  - 1.27.1：页面文本 `"Contract form"`，**值不见了**（同一份文件换成 ASCII 值时能读到 `Amount: Total 1,500`，说明测试文件本身没问题）。
  - 1.27.2：页面文本 `"## Contract form\n\n金额: 合同金额 1,500元"`。
- **建议**：升到 1.27.2，并把这个用例作为回归测试留在 `inspect.rs`（本次实验已还原，未提交）。

### 2.3 安全的小升级（已实测）

- **`ai` 7.1.0**：PageWise 用到的导出（`experimental_createSteering`、`Experimental_Steering*`、`ToolLoopAgent`、`InvalidToolInputError`、`StopCondition`、`ToolCallRepairFunction`、`convertToModelMessages`、`toUIMessageStream`、`smoothStream`、`isStepCount`、超时里的 `firstChunkMs`/`chunkMs`）都在。7.1.0 列出的新能力里，`firstChunkMs`、`streamRetries`、按步覆盖调用设置、steering 都已经在用；`toolCallConcurrency`、`toolSearch`、code mode、`experimental_decide`、批处理、实时语音、`WorkflowAgent` 与 PageWise 无关（`experimental_decide` 会把 v33 删掉的"让模型裁判"带回来，不做）。`onStepError` 可以和 §2.1 第 4 条一起考虑。
- **`jsdom` 31 / `oxc-transform-react` / `playwright` 1.65.2**：临时装上后全量测试 1,627 条通过、`npm run build`（含预检与分包体积门）通过、`ui:inventory` 18/18；已还原。
- **更正（同日，CI 发现）**：`oxc-transform-react` 0.158 在本地 `npm install` 时装上了，但 CI 的严格 `npm ci` 拒绝：`@vitejs/plugin-react` 6.3.1（当前最新）把它声明为 `>=0.152.0 <0.157.0` 的可选对等依赖。本地验证漏了 `npm ci` 这一步。改为 0.156.0（允许范围内最新），`npm ci`、全量测试、构建均通过。等 plugin-react 放宽范围再升。

### 2.4 没测成的

- **ONNX Runtime 1.32**：计划是把 1.32 的 `libonnxruntime.so` 换进一份运行时目录的拷贝，跑 `eval/ocr.eval.ts`（本轮先跑了 1.28 基线：51 页，平均每页 2,123 ms，全部门槛通过）。直接加载从 PyPI 下载、未固定哈希的原生库被这个环境拒绝；这个判断是对的——这类二进制应像现有运行时一样在 `scripts/fetch-ocr-runtime.mjs` 里按 SHA-256 固定，再在 CI 的 `eval` 任务里比较。**收益未验证**。
- **PP-OCRv6 Medium 模型**：同理，需要下载模型文件，放到 CI 按哈希固定后用同一套 eval 比较准确率与耗时。
- **pdf.js 渲染 worker、steering `interrupt`**：v35 评估已列为需要单独 spike，本轮无新信息。

---

## 3. 建议的顺序

1. **立即（可以随下一个版本，也可以单独一个小 PR）**：`pdf-inspector` 1.27.2 + 回归测试；`ai` / `@ai-sdk/openai` / `@ai-sdk/react` / `lucide-react` 一起升；`jsdom` 31、`oxc-transform-react` 0.156、`playwright` 1.65.2。
2. **下一个大版本的主项**：§2.1——`openai` 走 Responses API（`store: false`）、能力改用 `openaiModelCapabilities()`、补上下文窗口、显示 SDK 警告。需要一个真实 OpenAI key 做端到端验证。
3. **CI spike（只出数据）**：ONNX Runtime 1.32、PP-OCRv6 Medium，按哈希固定后跑 `eval/ocr.eval.ts` 对比。
4. **继续等上游**：lopdf 0.47、oar-ocr 0.11（等 pdf-inspector 升级）。

## 4. 核验记录

- **实测**：`npm outdated`；crates.io / PyPI 版本；`ai` 7.1.0 等三个包 `npm pack` 后只读 changelog 与类型；`pdf-inspector` 1.27.2 `.crate` 只读并与 1.27.1 源码对比；表单值回归实验（1.27.1 失败 / 1.27.2 通过，已还原）；OpenAI 端点复现（已删除）；能力表对 4 个模型的判定；dev 依赖三项升级后的测试 / 构建 / `ui:inventory`（已还原）；OCR eval 1.28 基线。
- **读代码**：`@ai-sdk/openai` dist 中的模型目录与 `requiresNoReasoningEffort` 逻辑；`openaiModelCapabilities` 的类型；`llm.ts:406`、`agent.ts:175`、`model-capabilities.ts:193-206`、`inspect.rs:3163`。
- **未验证**：Responses API 下的端到端行为（无 API key）；`store: false` 时推理跨步传递是否需要手动 `include`；ONNX Runtime 1.32 与 PP-OCRv6 Medium 的收益。
