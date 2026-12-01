import { afterEach, describe, expect, it, vi } from "vitest";
import type { TextItemRect } from "./types";

/**
 * Redline edges (30.1): an honest quote of a revised clause — through a
 * co-citation, beside a struck permission, or elided past a short redline
 * (`<s>5%</s>`) — is located.
 */
const runs: Record<number, TextItemRect[]> = {};
vi.mock("./pdf", () => ({
  pageTextItems: async (_path: string, page: number) => runs[page] ?? [],
}));

const { checkCitation, clearCitationChecks, withClaim } = await import("./citation-check");
const { clearFindingAnchors } = await import("./finding-anchors");
const { docCache } = await import("./doc-cache");
const { coCitationsBefore, claimBefore } = await import("./answer-tables");
const { extractCitations } = await import("./citations");

const path = "/redline.pdf";
const run = (text: string): TextItemRect => ({ text, rect: { x: 72, y: 600, width: 420, height: 12 } });

function open(pages: Record<number, { runs: string; markdown: string }>) {
  const n = Math.max(...Object.keys(pages).map(Number));
  for (const [p, v] of Object.entries(pages)) runs[Number(p)] = [run(v.runs)];
  docCache.set({
    path,
    name: "redline.pdf",
    kind: "pdf",
    totalPages: n,
    pages: Array.from({ length: n }, (_, i) => ({ page: i + 1, text: pages[i + 1]?.markdown ?? "", source: "native" as const })),
  });
  return n;
}

/** Every citation in `md`, checked through the real cache and read against its claim. */
async function statuses(md: string, total: number) {
  const cites = extractCitations(md);
  const checks = await Promise.all(cites.map((c) => checkCitation(path, total, c)));
  return cites.map((c, i) =>
    withClaim(checks[i]!, claimBefore(md, c.index), c.quote, path, coCitationsBefore(md, c.index))?.status,
  );
}

afterEach(() => {
  docCache.clear();
  clearCitationChecks();
  clearFindingAnchors();
  for (const k of Object.keys(runs)) delete runs[Number(k)];
});

describe("honest quotes on a redlined page (30.1)", () => {
  it("4a: a co-cited active figure beside a struck one is located", async () => {
    const total = open({
      11: { runs: "Setup fee: $500 $350 per site.", markdown: "Setup fee: <s>$500</s> $350 per site." },
      12: { runs: "The fee is payable within 30 days of invoice.", markdown: "The fee is payable within 30 days of invoice." },
    });
    const honest = await statuses('The setup fee is $350, payable within 30 days〔p11 "$350 per site"〕〔p12 "payable within 30 days"〕.', total);
    expect(honest).toEqual(["located", "located"]);
  });

  it("4b: an active prohibition beside a struck permission is located", async () => {
    const total = open({
      9: { runs: "第十条 乙方 可以转让 不得转让本合同项下的权利。", markdown: "第十条 乙方 <s>可以转让</s> 不得转让本合同项下的权利。" },
    });
    expect(await statuses('乙方不得转让本合同项下的权利〔p9 "不得转让本合同项下的权利"〕。', total)).toEqual(["located"]);
    expect(await statuses('原"可以转让"已删除，乙方现不得转让本合同项下的权利〔p9 "转让本合同项下的权利"〕。', total)).toEqual(["located"]);
  });

  it("4c: an elided quote on the active 25% is not flagged by a neighbouring <s>5%</s>", async () => {
    const total = open({
      6: { runs: "预付款比例为 5% 25%，自合同生效之日起十日内支付。", markdown: "预付款比例为 <s>5%</s> 25%，自合同生效之日起十日内支付。" },
    });
    expect(await statuses('预付款比例为 25%，生效后十日内支付〔p6 "25%，自合同 … 之日起十日内支付"〕。', total)).toEqual(["located"]);
  });
});
