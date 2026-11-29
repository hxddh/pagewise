# 原生 OCR 技术验证：PP-OCRv6 Small 对比 tesseract.js 7

*2026-11-29，基线 `main` `276c44f`（v30.1.0）。起因见 [v31 评估](2026-11-29-pagewise-v31-evaluation.md) §4.3。证据口径：**实测**（本环境 Linux x64、4 vCPU 实际运行）；macOS 与 Windows **未测**。*

## 0. 结论

**PP-OCRv6 Small 在中文、表格和真实文档上明显领先 Tesseract，速度相当，误报率相同。建议作为 v32 的候选主题推进。** 但它不能直接替换：需要做一个版面顺序修复（§3.2，这个修复本身对 Tesseract 也安全，可以先放进 v31），而且三个平台都要打包 ONNX Runtime。

| 定位率（同一批图片、同一批引文、同一套打分） | tesseract.js 7（现状） | PP-OCRv6 Small | PP-OCRv6 Small + §3.2 修复 |
|---|---:|---:|---:|
| 英文正文 | 98.6% | 98.6% | 98.6% |
| **中文正文** | 88.0% | **98.9%** | **98.9%** |
| 双栏 | 90.5% | 77.8% | **100.0%** |
| **表格** | 71.7% | **98.4%** | **98.4%** |
| **生成语料合计**（650 条） | 87.5% | 93.5% | **98.9%** |
| 抓取文档（含一份真实扫描件，360 条） | 68.6% | 86.1% | 86.4% |
| 被篡改的引文误判为找到 | 1 / 1,979（0.1%） | 2 / 1,979（0.1%） | 2 / 1,979（0.1%） |
| 每页中位耗时 | 2,266 ms | 2,236 ms | 2,236 ms |

按文档（未加修复）：

| 文档 | tesseract.js 7 | PP-OCRv6 Small |
|---|---:|---:|
| contract-zh-rl（中文合同） | 76.0% | 99.0% |
| contract-zh（中文合同） | 72.0% | 100.0% |
| gpl-3.0 | 98.6% | 98.6% |
| mpl-2.0（双栏） | 92.3% | 70.1%（修复后 100%） |
| paper-en（双栏） | 85.8% | 97.3% |
| geobase-data-model | 62.0% | 86.9% |
| vicksburg-ocr（真实历史扫描件） | 80.2% | 84.7% |

## 1. 方法

- **同一批图片**：`eval/ocr.eval.ts` 已把语料每页渲染成图片（英文 200 dpi、中文 300 dpi，与应用的 `ocrDpiFor` 一致）。Tesseract 的结果取自它的缓存；PP-OCR 的结果由新建的 `eval/ocr-native/`（独立 Rust 工程，调用 `pdf-inspector` 1.27.1 的 `OarOcrEngine`）读同一批图片生成。
- **同一套版面处理**：两者都经过应用自己的 `ocrPageFrom`（分栏、阅读顺序、词到文本块的映射）。PP-OCR 输出的是文本行，按字符数等比切成词框（14.0 的结论：词级文本块定位率更高）。
- **同一套打分**：同样的引文（`eval/lib/quotes.ts`）、同样的 `locateQuote`、同样的篡改用例。
- **对比工具**：`eval/ocr-native.eval.ts`，只报告、不设门槛；没有 PP-OCR 结果时自动跳过，不影响 CI。
- **耗时条件**：Tesseract 是 Node 里两个 WASM worker 并行；PP-OCR 是单进程逐页，ONNX Runtime 默认多线程。两者条件不同，只能说“量级相当”。

复现：

```bash
cd eval/ocr-native && cargo build --release
```

```bash
ORT_DYLIB_PATH=/path/to/libonnxruntime.so.1.28.0 eval/ocr-native/target/release/pagewise-ocr-native-spike <模型目录> eval/out/scans eval/out/ocr-native
```

```bash
ORT_DYLIB_PATH=/path/to/libonnxruntime.so.1.28.0 eval/ocr-native/target/release/pagewise-ocr-native-spike <模型目录> eval/out/scans-300 eval/out/ocr-native-300 contract-zh contract-zh-rl
```

```bash
npx vitest run --config eval/vitest.config.ts eval/ocr-native.eval.ts
```

## 2. 代价（实测与查证）

| 项目 | 数值 | 说明 |
|---|---|---|
| 模型 | 31.1 MB | 检测 9.9 MB + 识别 21.2 MB + 字典 75 KB；三个文件的 SHA-256 与 `pdf-inspector` 内置清单一致 |
| ONNX Runtime | Linux x64 **24.3 MB** | 版本必须是 **1.28.0**（`ort` 2.0.0-rc.13 的要求）；macOS（universal）与 Windows 体积未测 |
| Rust 侧新增代码 | 验证程序 5.9 MB（release） | 含 OAR 与 ONNX 绑定；集成进应用后的增量需另测 |
| PDFium | **不需要** | 应用已用 pdf.js 渲染页面，把图片字节交给 Rust 即可；只有走 `pdf-inspector` 的整套渲染管线才需要 PDFium |
| 现有 Tesseract 资源 | 14 MB | `public/ocr/`，替换后可移除 |
| 工具链 | Rust ≥ 1.95 | 本机 1.97 满足 |
| 引擎启动 | 约 145 ms | 模型加载一次后复用 |

净增量粗估：每个平台安装包多约 40 MB（模型 31 MB + ONNX Runtime 24 MB − Tesseract 14 MB）。模型也可以首次使用时下载并校验（`model-download`），那样安装包只多 ONNX Runtime。

## 3. 集成时必须处理的问题

1. **`pdf-inspector` 1.27.1 的功能开关有 bug。** 只开 `ocr-oar` 编译失败（融合代码用到一个只在 `ocr` 总开关下才编译的函数），只能开 `ocr`，于是连带编进 PDFium 绑定和 HTTP 下载器。应向上游报告。
2. **双栏阅读顺序。** PP-OCR 按行返回结果（左栏一行、右栏一行交替），没有 Tesseract 那样按栏分块。`ocrPageFrom` 能检测到栏缝，但只要有一行窄文字压在栏缝上（例如页脚居中的页码），整段就退回按行排序，左右栏被拼成 `左 | 右`。**修复**：把压在栏缝上的窄行与通栏行同样当作分段线（`src/lib/ocr/ocr-result.ts` 一行判断）。实测效果：PP-OCR 双栏 77.8% → 100%；Tesseract 全部门槛仍通过、各项不降（抓取文档 68.6% → 68.9%），OCR 单测 31/31 通过。**这个修复与引擎无关，建议放进 v31。**
3. **标题按词拆框。** PP-OCR 会把两端对齐、字距很大的标题拆成每个词一个框，这些框的间距可能比栏缝还宽，所以不能靠间距合并，要依赖上面第 2 条的分栏逻辑。
4. **ONNX Runtime 的获取。** 微软 GitHub 发布页上按旧命名规则找不到 1.28.0 的 Linux 包（404）；本次改从 PyPI 官方 `onnxruntime` 1.28.0 wheel 中取出 `libonnxruntime.so`。正式集成要确定每个平台的可靠来源、校验方式，以及 macOS 的签名与公证。
5. **加载失败的退路。** ONNX Runtime 动态库加载失败时（缺文件、旧系统），应自动退回 Tesseract，不能让扫描件变成不可读。
6. **“完全本地”的表述。** 识别仍完全在本机进行；但如果模型改为首次使用时下载，需要在界面上说明一次并征得同意。

## 4. 建议

| 阶段 | 内容 |
|---|---|
| **v31** | 合入 §3.2 的栏缝分段修复（与引擎无关，对 Tesseract 安全）。同时请 `pdf-inspector` 上游修复 `ocr-oar` 功能开关，并升级 `lopdf`。 |
| **v32 候选** | 原生 OCR 替换 Tesseract：Rust 侧接收 pdf.js 渲染的页面图片，用 PP-OCRv6 识别；保留 Tesseract 作为加载失败时的退路；决定模型是随包还是首次下载。验收门：本文的对比表在 macOS 与 Windows 上复现，中文正文 ≥ 95%、表格 ≥ 95%、双栏 ≥ 95%、误报 ≤ 0.5%，每页中位耗时 ≤ 现状。 |
| **暂不做** | `pdf-inspector` 的 OCR 与原生文本融合管线（`fuse_ocr_pages`）：它要求 PDFium 渲染，和应用现有的 pdf.js 渲染路径重复，收益要单独评估。 |
