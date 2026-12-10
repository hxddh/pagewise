/**
 * Verified Playbooks, structured Record matrix export, Draft-from-Record
 * synthesis, and zero-key sample-document seeding (42.0).
 *
 * Every Playbook runs through PageWise's existing 6-tool agent loop and
 * deterministic verification gate (`finding-gate.ts` + `evaluateClaimAgainstPassage`),
 * so every extracted row in the matrix carries an exact page and verified quote.
 */
import {
  addFinding,
  getFindings,
  markSampleSeeded,
  sampleWasSeeded,
  type Finding,
  type FindingVerdict,
} from "./finding-store";
import { TRUST_DOUBTFUL, type Trust } from "./finding-trust";
import { csvSafeCell } from "./csv-cell";
import { fenceData, inlineData, quotedData } from "./prompt-fence";

export interface PlaybookItem {
  group: string;
  key: string;
  /** The group and key a zh-CN reader sees, and the model is asked to record (v42.1). */
  groupZh?: string;
  keyZh?: string;
  labelEn: string;
  labelZh: string;
}

/** The group and key of an item in the reader's language. */
export function localizedItem(item: PlaybookItem, locale: string): { group: string; key: string; label: string } {
  const isZh = locale === "zh-CN";
  return {
    group: isZh ? item.groupZh ?? item.group : item.group,
    key: isZh ? item.keyZh ?? item.key : item.key,
    label: isZh ? item.labelZh : item.labelEn,
  };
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
      { group: "Commercial", key: "Parties & Scope", groupZh: "商务", keyZh: "主体与标的", labelEn: "Parties, deliverables, and contract value", labelZh: "合同主体、标的与总金额" },
      { group: "Commercial", key: "Payment Terms", groupZh: "商务", keyZh: "付款条款", labelEn: "Payment schedule, milestones, and late-payment penalties", labelZh: "付款节点、比例与逾期违约金" },
      { group: "Liability", key: "Liability Cap", groupZh: "责任", keyZh: "责任上限", labelEn: "Aggregate liability cap and carve-outs", labelZh: "责任上限及除外情形（无限责任风险）" },
      { group: "Liability", key: "Indemnification", groupZh: "责任", keyZh: "赔偿", labelEn: "Indemnification obligations and IP infringement coverage", labelZh: "赔偿条款与知识产权侵权责任" },
      { group: "Term", key: "Termination & Renewal", groupZh: "期限", keyZh: "解除与续期", labelEn: "Termination rights, cure periods, and auto-renewal", labelZh: "解除条件、宽限期与自动续期" },
      { group: "Compliance", key: "Confidentiality & Data", groupZh: "合规", keyZh: "保密与数据", labelEn: "Confidentiality, data privacy, and security obligations", labelZh: "保密义务、数据隐私与安全限制" },
      { group: "Operations", key: "Warranty & SLA", groupZh: "运营", keyZh: "质保与 SLA", labelEn: "Warranty period, uptime SLA, and response times", labelZh: "质保期、可用率 SLA 与响应时限" },
      { group: "Dispute", key: "Governing Law & Venue", groupZh: "争议", keyZh: "适用法律与管辖", labelEn: "Governing law, arbitration, or court jurisdiction", labelZh: "适用法律与争议管辖机构" },
    ],
  },
  {
    id: "financial-figures",
    titleKey: "playbooks.financialFigures",
    descKey: "playbooks.financialFiguresDesc",
    items: [
      { group: "Top Line", key: "Revenue", groupZh: "收入", keyZh: "营业收入", labelEn: "Total revenue and period-over-period growth", labelZh: "营业收入及同比/环比增速" },
      { group: "Profitability", key: "Gross & Operating Margin", groupZh: "盈利能力", keyZh: "毛利率与营业利润率", labelEn: "Gross profit, operating income, and margins", labelZh: "毛利率、营业利润与利润率" },
      { group: "Profitability", key: "Net Income & EPS", groupZh: "盈利能力", keyZh: "净利润与每股收益", labelEn: "Net income / loss and diluted EPS", labelZh: "净利润/亏损与每股收益" },
      { group: "Cash & Debt", key: "Cash Flow & Liquidity", groupZh: "现金与负债", keyZh: "现金流与流动性", labelEn: "Operating cash flow, cash balance, and debt", labelZh: "经营现金流、现金储备与负债情况" },
      { group: "Outlook", key: "Guidance & Risks", groupZh: "展望", keyZh: "业绩指引与风险", labelEn: "Forward guidance, commitments, and material risks", labelZh: "业绩指引、重大承诺与风险提示" },
      { group: "Accounting", key: "Unit Scale & Non-GAAP", groupZh: "会计", keyZh: "单位与非通用口径", labelEn: "Table unit banners, accounting basis, and adjustments", labelZh: "报表单位、会计准则与非通用口径调整" },
    ],
  },
  {
    id: "paper-critique",
    titleKey: "playbooks.paperCritique",
    descKey: "playbooks.paperCritiqueDesc",
    items: [
      { group: "Problem", key: "Core Claim", groupZh: "问题", keyZh: "核心主张", labelEn: "Research problem, thesis, and main contribution", labelZh: "核心问题、假设与主要贡献" },
      { group: "Method", key: "Methodology", groupZh: "方法", keyZh: "研究方法", labelEn: "System design, algorithm, or experimental setup", labelZh: "方法设计、模型或实验方案" },
      { group: "Evaluation", key: "Datasets & Baselines", groupZh: "评估", keyZh: "数据集与基线", labelEn: "Datasets, workloads, and baseline comparisons", labelZh: "数据集、测试负载与对比基线" },
      { group: "Evaluation", key: "Headline Results", groupZh: "评估", keyZh: "核心结果", labelEn: "Key quantitative gains, overhead, and ablations", labelZh: "核心量化指标、开销与消融结果" },
      { group: "Limits", key: "Limitations & Failures", groupZh: "局限", keyZh: "局限与失效", labelEn: "Stated limitations, failure cases, or threats to validity", labelZh: "局限性、失效场景与有效性威胁" },
    ],
  },
];

/**
 * Parse a user-supplied Markdown checklist into a runnable Playbook (42.0).
 * Supports `## Group` headings and `- [ ] Item`, `- Item`, `* Item`, or `1. Item` lines.
 */
export function parseCustomPlaybook(
  markdown: string,
  customTitle?: string,
  locale = "en",
): Playbook | null {
  const lines = markdown.split(/\r?\n/);
  let currentGroup = locale === "zh-CN" ? "清单" : "Checklist";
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
  const lines = playbook.items.map((item, idx) => {
    const { group, key, label } = localizedItem(item, locale);
    return isZh
      ? `${idx + 1}. [${inlineData(group, 64)}] ${inlineData(key, 80)}：${inlineData(label, 300)}`
      : `${idx + 1}. [${inlineData(group, 64)}] ${inlineData(key, 80)}: ${inlineData(label, 300)}`;
  });
  // A custom checklist is pasted text — often copied out of a PDF — so it is
  // fenced as data; the built-in ones are ours (v42.1).
  const checklist = playbook.id === "custom" ? fenceData(lines, locale) : lines.join("\n");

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
 * Trust states the memo may state as fact: the reader confirmed it, or its
 * quote was found on the page it cites in the open file (v42.1). `unverified`
 * — no quote, or a placement nobody has resolved yet — is NOT among them; it
 * goes to the re-check block with the doubtful ones. So does an entry passed
 * without a trust state.
 */
export const TRUST_DRAFT_VERIFIED: ReadonlySet<Trust> = new Set(["confirmed", "located"]);

/**
 * Build a prompt that synthesizes a clean executive memo from the document's
 * Record entries while honoring `trustOf` (42.0). Only `confirmed` and
 * `located` entries are listed as verified facts; everything else (`unverified`,
 * `stale`, `mismatch`, `unlocated`, `unreadable`, `unconfirmed`, or no trust
 * given) is isolated in a re-check block so the model never presents an
 * unchecked claim as fact. Record text is quoted and fenced as data (v42.1).
 */
export function buildDraftFromRecordPrompt(
  entries: ReadonlyArray<Finding | DraftRecordEntry>,
  locale: string,
): string {
  const isZh = locale === "zh-CN";
  const normalized: DraftRecordEntry[] = entries
    .map((e) => ("finding" in e ? e : { finding: e, trust: undefined }))
    .filter((e) => e.trust !== "retracted");

  const known = normalized.filter((e) => e.trust && TRUST_DRAFT_VERIFIED.has(e.trust)).slice(0, 40);
  const doubtful = normalized.filter((e) => !e.trust || !TRUST_DRAFT_VERIFIED.has(e.trust)).slice(0, 20);

  const formatEntry = (e: DraftRecordEntry, idx: number) => {
    const f = e.finding;
    const tag = [
      f.group ? inlineData(f.group, 64) : "",
      f.key ? inlineData(f.key, 80) : "",
      f.verdict ? f.verdict.toUpperCase() : "",
      e.trust && TRUST_DOUBTFUL.has(e.trust) ? e.trust.toUpperCase() : "",
      !e.trust || e.trust === "unverified" ? "UNVERIFIED" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const prefix = tag ? `[${tag}] ` : "";
    const pages = f.pages.map((p) => `p${p}`).join(", ");
    const quote = f.evidence ? ` — ${quotedData(f.evidence, 180)}` : "";
    return `${idx + 1}. ${prefix}${quotedData(f.claim)} (${pages}${quote})`;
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
        fenceData(knownLines, locale),
      );
    } else {
      parts.push(
        "以下「记录」条目目前均未经核实或存在待复核状态（可能因文档更新、数字不一致或原文未定位）。请在起草执行备忘录之前，先调用 `read` 逐一核对原文，只将核对属实的内容写入结论，未核实项需明确标注为待确认：",
      );
    }
    if (doubtfulLines.length > 0) {
      parts.push(
        "",
        "以下条目未经核实，或存在可疑/过时/未定位标记，严禁直接当作已核实事实引用；如需纳入备忘录，请先重新 `read` 对应页码核验原文，或在「待确认事项」中如实说明其状态：",
        "",
        fenceData(doubtfulLines, locale),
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
      fenceData(knownLines, locale),
    );
  } else {
    parts.push(
      "None of the active Record entries below is verified yet (unchecked, stale, mismatched, or unlocated). Re-read the cited pages with `read` to verify them before drafting the executive memo, and clearly flag anything that cannot be confirmed:",
    );
  }
  if (doubtfulLines.length > 0) {
    parts.push(
      "",
      "Doubtful entries requiring re-verification (DO NOT present as verified facts without re-reading the cited pages first; otherwise list them under Items to Resolve with their current warning status):",
      "",
      fenceData(doubtfulLines, locale),
    );
  }
  return parts.join("\n");
}

const csvCell = csvSafeCell;

export interface RecordCsvLabels {
  group: string;
  key: string;
  verdict: string;
  value: string;
  claim: string;
  pages: string;
  evidence: string;
  status: string;
  /** The verdict words the reader sees (v42.1); the raw `risk`/`ok` when omitted. */
  verdicts?: Partial<Record<FindingVerdict, string>>;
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
      finding.verdict ? labels.verdicts?.[finding.verdict] ?? finding.verdict : "",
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
      author: finding.origin ?? finding.author ?? "assistant",
      ...(finding.originAuthor ? { originAuthor: finding.originAuthor } : {}),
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
  groupZh: string;
  keyZh: string;
  verdict: FindingVerdict;
  value: string;
  valueZh: string;
  claimEn: string;
  claimZh: string;
  evidence: string;
}

const SAMPLE_SEED_ENTRIES: readonly SampleSeedEntry[] = [
  {
    pages: [1],
    group: "Commercial",
    key: "Delivery & Value",
    groupZh: "商务",
    keyZh: "交付与金额",
    verdict: "info",
    value: "45 days · $320,000",
    valueZh: "45 天 · 320,000 美元",
    claimEn: "Supplier delivers two digital radiography units and one workstation within 45 calendar days ($320,000 total contract value).",
    claimZh: "供应方须在合同签署后 45 个自然日内交付两套数字 X 射线系统与一台诊断工作站，合同总价 320,000 美元。",
    evidence: 'delivers two digital radiography units and one diagnostic workstation to Riverside Clinic ("Buyer") within 45 calendar days',
  },
  {
    pages: [2],
    group: "Operations",
    key: "Warranty & Uptime",
    groupZh: "运营",
    keyZh: "质保与可用率",
    verdict: "ok",
    value: "36 months / 60 months · 98.5%",
    valueZh: "36 个月 / 60 个月 · 98.5%",
    claimEn: "System warranty is 36 months (60 months for flat-panel detectors) with a 98.5% annual uptime guarantee.",
    claimZh: "整机质保 36 个月（平板探测器 60 个月），并承诺年可用率不低于 98.5%。",
    evidence: "The complete system carries a 36-month warranty from final acceptance, while flat-panel detector modules are covered for 60 months.",
  },
  {
    pages: [2],
    group: "Liability",
    key: "Liability Cap Carve-Out",
    groupZh: "责任",
    keyZh: "责任上限除外情形",
    verdict: "risk",
    value: "100% ($320,000) + uncapped privacy",
    valueZh: "100%（320,000 美元）+ 隐私违约不设上限",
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
 *
 * Once per sample, ever (v42.1): seeding is remembered under the file's
 * fingerprint, so a reader who deletes the seeded entries does not see them
 * come back on the next open. Seeds carry `origin: "sample"` — no model ran,
 * and the record says "Sample", not "Assistant".
 */
export async function seedSampleFindings(
  path: string,
  stamp: string,
  locale: string,
  pages?: ReadonlyArray<{ page: number; text: string }>,
  fingerprint?: string,
): Promise<number> {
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
  const seedKey = fingerprint || baseName.toLowerCase();
  if (await sampleWasSeeded(seedKey)) return 0;
  if (getFindings(path).length > 0) {
    // Seeded by 42.0 already, or the reader's own work: either way, done.
    await markSampleSeeded(seedKey).catch(() => {});
    return 0;
  }
  const isZh = locale === "zh-CN";
  let added = 0;
  for (const item of SAMPLE_SEED_ENTRIES) {
    const created = addFinding(path, {
      pages: item.pages,
      claim: isZh ? item.claimZh : item.claimEn,
      evidence: item.evidence,
      stamp,
      group: isZh ? item.groupZh : item.group,
      key: isZh ? item.keyZh : item.key,
      verdict: item.verdict,
      value: isZh ? item.valueZh : item.value,
      origin: "sample",
    });
    if (created) added += 1;
  }
  await markSampleSeeded(seedKey).catch(() => {});
  return added;
}
