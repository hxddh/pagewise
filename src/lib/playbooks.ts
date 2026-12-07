/**
 * Verified Playbooks, structured Record matrix export, Draft-from-Record
 * synthesis, and zero-key sample-document seeding (42.0).
 *
 * Every Playbook runs through PageWise's existing 6-tool agent loop and
 * deterministic verification gate (`finding-gate.ts` + `evaluateClaimAgainstPassage`),
 * so every extracted row in the matrix carries an exact page and verified quote.
 */
import { addFinding, getFindings, type Finding, type FindingVerdict } from "./finding-store";
import { TRUST_DOUBTFUL, TRUST_KNOWN, type Trust } from "./finding-trust";

export interface PlaybookItem {
  group: string;
  key: string;
  labelEn: string;
  labelZh: string;
}

export interface Playbook {
  id: string;
  titleKey: string;
  descKey: string;
  customTitle?: string;
  items: readonly PlaybookItem[];
}

export const BUILTIN_PLAYBOOKS: readonly Playbook[] = [
  {
    id: "contract-risk",
    titleKey: "playbooks.contractRisk",
    descKey: "playbooks.contractRiskDesc",
    items: [
      { group: "Commercial", key: "Parties & Scope", labelEn: "Parties, deliverables, and contract value", labelZh: "合同主体、标的与总金额" },
      { group: "Commercial", key: "Payment Terms", labelEn: "Payment schedule, milestones, and late-payment penalties", labelZh: "付款节点、比例与逾期违约金" },
      { group: "Liability", key: "Liability Cap", labelEn: "Aggregate liability cap and carve-outs", labelZh: "责任上限及除外情形（无限责任风险）" },
      { group: "Liability", key: "Indemnification", labelEn: "Indemnification obligations and IP infringement coverage", labelZh: "赔偿条款与知识产权侵权责任" },
      { group: "Term", key: "Termination & Renewal", labelEn: "Termination rights, cure periods, and auto-renewal", labelZh: "解除条件、宽限期与自动续期" },
      { group: "Compliance", key: "Confidentiality & Data", labelEn: "Confidentiality, data privacy, and security obligations", labelZh: "保密义务、数据隐私与安全限制" },
      { group: "Operations", key: "Warranty & SLA", labelEn: "Warranty period, uptime SLA, and response times", labelZh: "质保期、可用率 SLA 与响应时限" },
      { group: "Dispute", key: "Governing Law & Venue", labelEn: "Governing law, arbitration, or court jurisdiction", labelZh: "适用法律与争议管辖机构" },
    ],
  },
  {
    id: "financial-figures",
    titleKey: "playbooks.financialFigures",
    descKey: "playbooks.financialFiguresDesc",
    items: [
      { group: "Top Line", key: "Revenue", labelEn: "Total revenue and period-over-period growth", labelZh: "营业收入及同比/环比增速" },
      { group: "Profitability", key: "Gross & Operating Margin", labelEn: "Gross profit, operating income, and margins", labelZh: "毛利率、营业利润与利润率" },
      { group: "Profitability", key: "Net Income & EPS", labelEn: "Net income / loss and diluted EPS", labelZh: "净利润/亏损与每股收益" },
      { group: "Cash & Debt", key: "Cash Flow & Liquidity", labelEn: "Operating cash flow, cash balance, and debt", labelZh: "经营现金流、现金储备与负债情况" },
      { group: "Outlook", key: "Guidance & Risks", labelEn: "Forward guidance, commitments, and material risks", labelZh: "业绩指引、重大承诺与风险提示" },
      { group: "Accounting", key: "Unit Scale & Non-GAAP", labelEn: "Table unit banners, accounting basis, and adjustments", labelZh: "报表单位、会计准则与非通用口径调整" },
    ],
  },
  {
    id: "paper-critique",
    titleKey: "playbooks.paperCritique",
    descKey: "playbooks.paperCritiqueDesc",
    items: [
      { group: "Problem", key: "Core Claim", labelEn: "Research problem, thesis, and main contribution", labelZh: "核心问题、假设与主要贡献" },
      { group: "Method", key: "Methodology", labelEn: "System design, algorithm, or experimental setup", labelZh: "方法设计、模型或实验方案" },
      { group: "Evaluation", key: "Datasets & Baselines", labelEn: "Datasets, workloads, and baseline comparisons", labelZh: "数据集、测试负载与对比基线" },
      { group: "Evaluation", key: "Headline Results", labelEn: "Key quantitative gains, overhead, and ablations", labelZh: "核心量化指标、开销与消融结果" },
      { group: "Limits", key: "Limitations & Failures", labelEn: "Stated limitations, failure cases, or threats to validity", labelZh: "局限性、失效场景与有效性威胁" },
    ],
  },
];

/**
 * Parse a user-supplied Markdown checklist into a runnable Playbook (42.0).
 * Supports `## Group` headings and `- [ ] Item`, `- Item`, `* Item`, or `1. Item` lines.
 */
export function parseCustomPlaybook(markdown: string, customTitle?: string): Playbook | null {
  const lines = markdown.split(/\r?\n/);
  let currentGroup = "Checklist";
  const items: PlaybookItem[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      currentGroup = heading[1]!.trim().slice(0, 48);
      continue;
    }
    const itemMatch = /^(?:[-*•]\s*(?:\[[ xX]?\]\s*)?|\d+[.)]\s+)(.+)$/.exec(line);
    const body = (itemMatch ? itemMatch[1]! : line).trim();
    if (body.length < 2) continue;
    const colon = body.match(/^([^:：]{2,40})[:：]\s*(.+)$/);
    const key = (colon ? colon[1]! : body).trim().slice(0, 48);
    const desc = (colon ? colon[2]! : body).trim();
    items.push({
      group: currentGroup,
      key,
      labelEn: desc,
      labelZh: desc,
    });
    if (items.length >= 24) break;
  }
  if (items.length === 0) return null;
  return {
    id: "custom",
    titleKey: "playbooks.customTitle",
    descKey: "playbooks.customDesc",
    customTitle: customTitle?.trim() || undefined,
    items,
  };
}

/**
 * Build a cache-friendly, deterministic prompt that drives the assistant to
 * execute a Playbook and record every verified item into the Record matrix.
 */
export function buildPlaybookPrompt(playbook: Playbook, locale: string): string {
  const isZh = locale === "zh-CN";
  const checklist = playbook.items
    .map((item, idx) =>
      isZh
        ? `${idx + 1}. [${item.group}] ${item.key}：${item.labelZh}`
        : `${idx + 1}. [${item.group}] ${item.key}: ${item.labelEn}`,
    )
    .join("\n");

  if (isZh) {
    return [
      "请按以下核查清单对当前文档执行逐项审阅，并在确认原文后使用 `record` 工具逐条写入记录（每条填写 `group`、`key`、`verdict`（ok/risk/missing/info）、`value` 简短结论、`pages` 及精确原文 `evidence`）：",
      "",
      checklist,
      "",
      "要求：",
      "1. 先查看目录/搜索定位相关页，再精读原文；切勿凭记忆猜测数字或条款。",
      "2. 存在明显风险、例外或不利条款时将 `verdict` 标为 `risk`；文档确实未提及的项明确注明“文档未提及”。",
      "3. 最后输出一份带精确引文〔pN \"原文\"〕的结构化汇总表。",
    ].join("\n");
  }

  return [
    "Run a structured review of the open document against this checklist. For each verified item, call `record` with `group`, `key`, `verdict` (`ok` | `risk` | `missing` | `info`), concise `value`, exact `pages`, and verbatim `evidence`:",
    "",
    checklist,
    "",
    "Rules:",
    "1. Use `outline`, `search`, and `read` to verify every item directly from the text; never guess figures or terms.",
    "2. Mark material risks, carve-outs, or adverse clauses with `verdict: \"risk\"`; if an item is genuinely absent after searching, state that clearly.",
    "3. Finish with a concise Markdown summary table where every substantive cell carries a verbatim citation 〔pN \"quote\"〕.",
  ].join("\n");
}

export interface DraftRecordEntry {
  finding: Finding;
  trust?: Trust;
}

/**
 * Build a prompt that synthesizes a clean executive memo from the document's
 * Record entries while honoring `trustOf` (42.0). Known entries (`confirmed`,
 * `located`, `unverified`) are listed as verified facts; doubtful entries
 * (`stale`, `mismatch`, `unlocated`, `unreadable`, `unconfirmed`) are isolated
 * in a re-check block so the model never presents known-invalid claims as fact.
 */
export function buildDraftFromRecordPrompt(
  entries: ReadonlyArray<Finding | DraftRecordEntry>,
  locale: string,
): string {
  const isZh = locale === "zh-CN";
  const normalized: DraftRecordEntry[] = entries
    .map((e) => ("finding" in e ? e : { finding: e, trust: undefined }))
    .filter((e) => e.trust !== "retracted");

  const known = normalized.filter((e) => !e.trust || TRUST_KNOWN.has(e.trust)).slice(0, 40);
  const doubtful = normalized.filter((e) => e.trust && TRUST_DOUBTFUL.has(e.trust)).slice(0, 20);

  const formatEntry = (e: DraftRecordEntry, idx: number) => {
    const f = e.finding;
    const tag = [
      f.group,
      f.key,
      f.verdict ? f.verdict.toUpperCase() : "",
      e.trust && TRUST_DOUBTFUL.has(e.trust) ? e.trust.toUpperCase() : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const prefix = tag ? `[${tag}] ` : "";
    const pages = f.pages.map((p) => `p${p}`).join(", ");
    const quote = f.evidence ? ` — "${f.evidence.slice(0, 180)}"` : "";
    return `${idx + 1}. ${prefix}${f.claim} (${pages}${quote})`;
  };

  const knownLines = known.map(formatEntry);
  const doubtfulLines = doubtful.map(formatEntry);

  if (isZh) {
    const parts: string[] = [];
    if (knownLines.length > 0) {
      parts.push(
        "请严格基于以下已核实的「记录」结论，起草一份结构清晰、可直接发送给团队的执行备忘录（包含核心结论、关键风险/待确认事项与行动建议）。",
        "请只将下方「已核实条目」作为事实依据，并在每个关键论点后保留页码与引文标注〔pN \"原文\"〕，不要引入记录之外的未核实信息：",
        "",
        ...knownLines,
      );
    } else {
      parts.push(
        "以下「记录」条目目前均存在待复核状态（可能因文档更新、数字不一致或原文未定位）。请在起草执行备忘录之前，先调用 `read` 逐一核对原文，只将核对属实的内容写入结论，未核实项需明确标注为待确认：",
      );
    }
    if (doubtfulLines.length > 0) {
      parts.push(
        "",
        "以下条目存在可疑/过时/未定位标记，严禁直接当作已核实事实引用；如需纳入备忘录，请先重新 `read` 对应页码核验原文，或在「待确认事项」中如实说明其状态：",
        "",
        ...doubtfulLines,
      );
    }
    return parts.join("\n");
  }

  const parts: string[] = [];
  if (knownLines.length > 0) {
    parts.push(
      "Draft a concise, executive-ready memo strictly from the verified Record entries below (Executive Summary, Key Findings, Risks / Items to Resolve, Recommended Next Steps).",
      "Treat only the verified entries below as established facts, preserving exact page citations 〔pN \"quote\"〕 for every key point without introducing unverified claims:",
      "",
      ...knownLines,
    );
  } else {
    parts.push(
      "All active Record entries below are flagged as doubtful (stale, mismatched, or unlocated). Re-read the cited pages with `read` to verify them before drafting the executive memo, and clearly flag anything that cannot be confirmed:",
    );
  }
  if (doubtfulLines.length > 0) {
    parts.push(
      "",
      "Doubtful entries requiring re-verification (DO NOT present as verified facts without re-reading the cited pages first; otherwise list them under Items to Resolve with their current warning status):",
      "",
      ...doubtfulLines,
    );
  }
  return parts.join("\n");
}

function csvCell(value: string): string {
  const clean = value.replace(/\r?\n/g, " ").trim();
  const safe = /^[=+\-@\t\r]/.test(clean) ? `'${clean}` : clean;
  if (/[",\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

export interface RecordCsvLabels {
  group: string;
  key: string;
  verdict: string;
  value: string;
  claim: string;
  pages: string;
  evidence: string;
  status: string;
}

export function findingsToCsv(
  rows: ReadonlyArray<{ finding: Finding; trustLabel: string }>,
  labels: RecordCsvLabels,
): string {
  const header = [
    labels.group,
    labels.key,
    labels.verdict,
    labels.value,
    labels.claim,
    labels.pages,
    labels.evidence,
    labels.status,
  ]
    .map(csvCell)
    .join(",");
  const body = rows.map(({ finding, trustLabel }) =>
    [
      finding.group ?? "",
      finding.key ?? "",
      finding.verdict ?? "",
      finding.value ?? "",
      finding.claim,
      finding.pages.join("; "),
      finding.evidence,
      trustLabel,
    ]
      .map(csvCell)
      .join(","),
  );
  return `\uFEFF${[header, ...body].join("\n")}\n`;
}

export function findingsToJson(rows: ReadonlyArray<{ finding: Finding; trust: string }>): string {
  return `${JSON.stringify(
    rows.map(({ finding, trust }) => ({
      id: finding.id,
      group: finding.group ?? null,
      key: finding.key ?? null,
      verdict: finding.verdict ?? null,
      value: finding.value ?? null,
      claim: finding.claim,
      pages: finding.pages,
      evidence: finding.evidence,
      trust,
      confirmed: Boolean(finding.confirmedAt),
      author: finding.author ?? "assistant",
      createdAt: finding.createdAt,
    })),
    null,
    2,
  )}\n`;
}

interface SampleSeedEntry {
  pages: number[];
  group: string;
  key: string;
  verdict: FindingVerdict;
  value: string;
  claimEn: string;
  claimZh: string;
  evidence: string;
}

const SAMPLE_SEED_ENTRIES: readonly SampleSeedEntry[] = [
  {
    pages: [1],
    group: "Commercial",
    key: "Delivery & Value",
    verdict: "info",
    value: "45 days · $320,000",
    claimEn: "Supplier delivers two digital radiography units and one workstation within 45 calendar days ($320,000 total contract value).",
    claimZh: "供应方须在合同签署后 45 个自然日内交付两套数字 X 射线系统与一台诊断工作站，合同总价 320,000 美元。",
    evidence: 'delivers two digital radiography units and one diagnostic workstation to Riverside Clinic ("Buyer") within 45 calendar days',
  },
  {
    pages: [2],
    group: "Operations",
    key: "Warranty & Uptime",
    verdict: "ok",
    value: "36 months / 60 months · 98.5%",
    claimEn: "System warranty is 36 months (60 months for flat-panel detectors) with a 98.5% annual uptime guarantee.",
    claimZh: "整机质保 36 个月（平板探测器 60 个月），并承诺年可用率不低于 98.5%。",
    evidence: "The complete system carries a 36-month warranty from final acceptance, while flat-panel detector modules are covered for 60 months.",
  },
  {
    pages: [2],
    group: "Liability",
    key: "Liability Cap Carve-Out",
    verdict: "risk",
    value: "100% ($320,000) + uncapped privacy",
    claimEn: "Aggregate liability is capped at 100% of contract value ($320,000), but confidentiality and patient data breaches are uncapped carve-outs.",
    claimZh: "累计赔偿上限为合同总价的 100%（320,000 美元），但保密与患者数据保护违约不在上限限制之内。",
    evidence: "Aggregate liability of either party under this Agreement shall not exceed 100% of the total contract value ($320,000), except for breaches of confidentiality or patient data protection.",
  },
];

function normalizeForSampleMatch(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Pre-seed three verified Playbook entries on first open of the bundled sample
 * PDF (`PageWise-Sample-Brief.pdf`) so first-time readers experience Living
 * Margin cards, clickable highlights, and the Structured Extraction Matrix
 * before configuring any API key (42.0). Verifies both the exact basename and
 * the presence of every seeded verbatim quote on its cited page so edited or
 * unrelated documents sharing a filename are never polluted.
 */
export function seedSampleFindings(
  path: string,
  stamp: string,
  locale: string,
  pages?: ReadonlyArray<{ page: number; text: string }>,
): number {
  const baseName = path.split(/[/\\]/).pop() ?? "";
  if (!/^PageWise-Sample-Brief\.pdf$/i.test(baseName)) return 0;
  if (!pages || pages.length < 2) return 0;
  const byPage = new Map(pages.map((p) => [p.page, normalizeForSampleMatch(p.text)]));
  for (const item of SAMPLE_SEED_ENTRIES) {
    const pageText = byPage.get(item.pages[0]!) ?? "";
    if (!pageText.includes(normalizeForSampleMatch(item.evidence))) {
      return 0;
    }
  }
  if (getFindings(path).length > 0) return 0;
  const isZh = locale === "zh-CN";
  let added = 0;
  for (const item of SAMPLE_SEED_ENTRIES) {
    const created = addFinding(path, {
      pages: item.pages,
      claim: isZh ? item.claimZh : item.claimEn,
      evidence: item.evidence,
      stamp,
      group: item.group,
      key: item.key,
      verdict: item.verdict,
      value: item.value,
    });
    if (created) added += 1;
  }
  return added;
}
