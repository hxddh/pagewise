# Reviews, evaluations and designs

The project's working record: every round of work since 3.1 started from one
of these documents, and CHANGELOG entries and code comments cite them by file
name and section (`docs/reviews/2026-10-14-pagewise-v19-next-major-review.md
§1`). They are kept as written, in the language they were written in (most
are Chinese), and are not updated afterwards: a later document corrects an
earlier one rather than editing it.

This index is the way in. One line per file, oldest first: the date in the
file name, the version the document is about, what kind of document it is,
and its own title.

| Kind | What it is |
|---|---|
| review | An audit of a shipped version: what is broken, with evidence |
| evaluation | The plan for round vN, from measuring the current release |
| direction | A "next major" review: what the next round should be about |
| design | A design for a feature before it was built |
| spike / pdf-inspector / dependencies | A technical investigation with measurements |
| bug hunt | A targeted search for defects |

When you add one: name it `YYYY-MM-DD-pagewise-v<N>-<kind>.md`, start it with
a `# ` title, and add its line here.

| Date | Version | Kind | Title |
|---|---|---|---|
| 2026-07-06 | 3.1.0 | review | [PageWise v3.1.0 架构与代码审查报告](2026-07-06-architecture-code-review.md) |
| 2026-07-07 | 3.4.0 | review | [PageWise v3.4.0 架构与代码审查报告（复审）](2026-07-07-architecture-code-review-v3.4.0.md) |
| 2026-07-07 | 3.4.2 | bug hunt | [PageWise v3.4.2 Bug 挖掘报告](2026-07-07-bug-hunt-v3.4.2.md) |
| 2026-08-03 | 4 | design | [PageWise v4 设计：一次解析，一个文档模型](2026-08-03-pagewise-v4-design.md) |
| 2026-08-03 | 4.1 | design | [PageWise 4.1 设计：把已经在手的数据用起来](2026-08-03-pagewise-v4.1-design.md) |
| 2026-08-03 | 4.2 | design | [PageWise 4.2 评估：把前两轮漏掉的收干净，再加一件真事](2026-08-03-pagewise-v4.2-design.md) |
| 2026-08-03 | 4.3 | design | [PageWise 4.3 评估：井快见底了，剩下的两件有证据](2026-08-03-pagewise-v4.3-design.md) |
| 2026-08-03 | — | pdf-inspector | [将 `firecrawl/pdf-inspector` 内置到 PageWise —— 可行性与价值评估](2026-08-03-pdf-inspector-integration-feasibility.md) |
| 2026-08-03 | — | design | [设计方案（第三版·极简）：换引擎，不换架构](2026-08-03-pdf-inspector-phase1-design.md) |
| 2026-08-03 | — | pdf-inspector | [`pdf-inspector` 能力实测验证](2026-08-03-pdf-inspector-validation.md) |
| 2026-08-04 | — | direction | [下个大版本复查：读完之后，什么都没留下](2026-08-04-pagewise-next-major-review.md) |
| 2026-08-04 | 4.4 | design | [PageWise 4.4 评估：文档里的链接，模型一个也看不见](2026-08-04-pagewise-v4.4-design.md) |
| 2026-08-04 | 5.0 | design | [多文档评估：一次只能问一份文档，这是产品真正的天花板](2026-08-04-pagewise-v5.0-design.md) |
| 2026-08-04 | 5.0 | design | [PageWise 5.0 设计：让读过的东西留下来](2026-08-04-pagewise-v5.0-marks-design.md) |
| 2026-08-04 | 5.1 | design | [PageWise 5.1 设计：标记也要能落在没有文字的地方](2026-08-04-pagewise-v5.1-design.md) |
| 2026-08-04 | 5.1 | review | [5.1 评估：两条线，一条我做得了，一条卡在你手上](2026-08-04-pagewise-v5.1-review.md) |
| 2026-08-04 | 5.2 | review | [5.2 评估：这一版该做分发，而且它比看上去容易](2026-08-04-pagewise-v5.2-review.md) |
| 2026-08-04 | 5.3 | review | [5.3 评估：pdf-inspector 收尾之后，剩下的最大一件仍是多文档](2026-08-04-pagewise-v5.3-review.md) |
| 2026-08-04 | 5.3 | review | [5.3 评估：UI/UE 的质变，只有一件配得上"质变"两个字](2026-08-04-pagewise-v5.3-ui-review.md) |
| 2026-08-04 | 6.1 | review | [6.1 评估：先把 6.0 的滚动坐实，再把签名铺好](2026-08-04-pagewise-v6.1-review.md) |
| 2026-08-04 | 6.2 | review | [6.2 评估：滚动还留着两处翻页时代的坐标假设，以及那个一直没补的根因](2026-08-04-pagewise-v6.2-review.md) |
| 2026-08-04 | — | pdf-inspector | [第八次挖掘 pdf-inspector：三个候选，全部被自己的实测否掉](2026-08-04-pdf-inspector-dig-round-8.md) |
| 2026-08-05 | 6.3 | review | [6.3 评估：六个不存在的变量、一批已经写歪的标记，以及一套只存在于纸面上的设计系统](2026-08-05-pagewise-v6.3-review.md) |
| 2026-08-05 | 7.0 | review | [7.0 评估：一次提问最多要重发 31 万 token，而缓存从来没命中过](2026-08-05-pagewise-v7.0-review.md) |
| 2026-08-06 | 7.1 | review | [7.1 评估：会话每一轮都把上一轮的"思考"再买一遍，以及输入框有十五种](2026-08-06-pagewise-v7.1-review.md) |
| 2026-08-06 | 7.2 | review | [7.2 评估：同一页可以被买两次，以及我上一版建了个没人用的组件](2026-08-06-pagewise-v7.2-review.md) |
| 2026-08-06 | 7.3 | review | [7.3 评估：7.2 的头号修复覆盖不到它自己举的例子](2026-08-06-pagewise-v7.3-review.md) |
| 2026-08-06 | 7.4 | review | [7.4 评估：又一个建好没人用的原语，这次它本该修的无障碍问题还在](2026-08-06-pagewise-v7.4-review.md) |
| 2026-08-06 | 7.5 | review | [7.5 评估：去重省下的页，附件又原样发了一遍；上一版的拆分只是把堆挪了个地方](2026-08-06-pagewise-v7.5-review.md) |
| 2026-08-08 | 7.6 | review | [7.6 评估：token 这条已经挖到单点了，UI 这条一次结构性的都还没做过](2026-08-08-pagewise-v7.6-review.md) |
| 2026-08-09 | 7.7 | review | [7.7 评估：上一轮我把「设置层测试稀薄」说错了；真正最薄的是 hooks，而每条消息都要穿过它](2026-08-09-pagewise-v7.7-review.md) |
| 2026-08-15 | 9.0 | design | [PageWise 9.0 — the document remembers](2026-08-15-pagewise-v9.0-design.md) |
| 2026-08-16 | 9.2 | design | [PageWise 9.2 — the record moves to where prose lives, and the reader can write in it](2026-08-16-pagewise-v9.2-design.md) |
| 2026-09-05 | 12.0 | design | [PageWise 12.0 — 一次阅读，一份可带走的成果](2026-09-05-pagewise-v12.0-design.md) |
| 2026-09-29 | 13 | direction | [现状复查与 13.0 方向：让回答本身成为证据](2026-09-29-pagewise-v13-next-major-review.md) |
| 2026-09-29 | 14 | evaluation | [14.0 评估：每一页都可核对](2026-09-29-pagewise-v14-evaluation.md) |
| 2026-09-29 | 15 | evaluation | [15.0 评估：引文成立，不止引文存在](2026-09-29-pagewise-v15-evaluation.md) |
| 2026-09-30 | 16 | evaluation | [16.0 评估：少一半的界面，同样的出处](2026-09-30-pagewise-v16-evaluation.md) |
| 2026-10-14 | 17 | direction | [17.0 方向评估：把答案当读物做](2026-10-14-pagewise-v17-next-major-review.md) |
| 2026-10-14 | 18 | direction | [18.0 方向评估：把工作台变成阅读器](2026-10-14-pagewise-v18-next-major-review.md) |
| 2026-10-14 | 19 | direction | [19.0 方向评估（重做）：减法](2026-10-14-pagewise-v19-next-major-review.md) |
| 2026-10-14 | 20 | direction | [v20 方向评估：答案住在纸边、每一句都被核对、扫描件配得上同样的问题](2026-10-14-pagewise-v20-next-major-review.md) |
| 2026-10-15 | 21 | direction | [v21 补充：六个角度](2026-10-15-pagewise-v21-angles.md) |
| 2026-10-15 | 21 | review | [v21 独立复核：先把数据、工具返回值和发布门修实，再谈下一个大版本](2026-10-15-pagewise-v21-independent-review.md) |
| 2026-10-15 | 21 | direction | [v21 方向评估：核对要能离开这一次会话，扫描表格配得上同样的问题](2026-10-15-pagewise-v21-next-major-review.md) |
| 2026-10-15 | 22 | evaluation | [v22 评估：第一次打开就能用](2026-10-15-pagewise-v22-evaluation.md) |
| 2026-10-15 | 23 | evaluation | [v23 评估：先有一个读者](2026-10-15-pagewise-v23-evaluation.md) |
| 2026-10-18 | 24 | evaluation | [v24 评估：回答站得住，第一次用不出错](2026-10-18-pagewise-v24-evaluation.md) |
| 2026-11-19 | 25 | evaluation | [PageWise v24.0.0 深度全面评审与 v25 质变蓝图](2026-11-19-pagewise-v25-evaluation.md) |
| 2026-11-29 | — | spike | [原生 OCR 技术验证：PP-OCRv6 Small 对比 tesseract.js 7](2026-11-29-native-ocr-spike.md) |
| 2026-11-29 | 31 | evaluation | [PageWise v30.1.0 评审与 v31 内容评估](2026-11-29-pagewise-v31-evaluation.md) |
| 2026-11-29 | 31 | review | [PageWise v31.0.0 评审：逐条核销](2026-11-29-pagewise-v31-review.md) |
| 2026-12-03 | 35 | direction | [35.0 方向评估：用依赖已有的能力，换掉手写的](2026-12-03-pagewise-v35-next-major-review.md) |
| 2026-12-04 | — | dependencies | [依赖评估：35.0.0 之后的新版本，以及可以深度利用的能力](2026-12-04-pagewise-dependency-review.md) |
| 2026-12-04 | 37 | direction | [PageWise 37.0 评估：agent native 与设置项](2026-12-04-pagewise-v37-next-major-review.md) |
| 2026-12-04 | 38 | direction | [PageWise 38.0 评估：一份文档，读透、答准](2026-12-04-pagewise-v38-qualitative-leap-review.md) |
| 2026-12-05 | 39 | review | [PageWise 39.0 评估：快、稳、少](2026-12-05-pagewise-v39-review.md) |
| 2026-12-11 | 44 | review | [PageWise v44 评估：依赖、打磨与 agent native](2026-12-11-pagewise-v44-review.md) |
| 2026-12-11 | 45 | direction | [PageWise v45 方向评估：快到无感、读得舒服、助手能做读者能做的事、看起来就是本机应用](2026-12-11-pagewise-v45-next-major-review.md) |
| 2026-12-14 | 46 | direction | [PageWise v46 方向评估：兑现 45 的承诺，再从一份文档走到一个书架](2026-12-14-pagewise-v46-next-major-review.md) |
| 2026-12-21 | 47 | review | [PageWise v47 review：47.0.0 全面深度复查](2026-12-21-pagewise-v47-review.md) |
| 2026-12-23 | 47.1 | review | [PageWise v47.1 review：47.1.0 复查，重点是它自己带来的回归](2026-12-23-pagewise-v47-1-review.md) |
| 2026-12-23 | 48 | direction | [PageWise v48 方向评估：先量得准，再答得准](2026-12-23-pagewise-v48-next-major-review.md) |
| 2026-12-23 | 48 | review | [PageWise v48 review：48.0.0 发布前全面复查](2026-12-23-pagewise-v48-review.md) |
| 2026-12-23 | 49 | direction | [PageWise v49 方向评估：精致](2026-12-23-pagewise-v49-next-major-review.md) |
| (undated) | 20 | spike | [v20 OCR spike：换引擎、升级感知、还是维持现状](v20-ocr-spike.md) |
