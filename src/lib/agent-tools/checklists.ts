import { BUILTIN_PLAYBOOKS, buildPlaybookPrompt, parseCustomPlaybook, type Playbook } from "../playbooks";
import { loadChecklists } from "../saved-checklists";

/**
 * The reader's checklists, for the assistant (45.0): the built-in playbooks
 * and the checklists the reader has run before, so "go through my NDA list"
 * works in the conversation and not only from the Record panel's buttons.
 *
 * Reached through `search` with `in: ["checklist"]` rather than a seventh
 * tool: every tool definition is paid on every step of every run
 * (agent-tool-prefix.test.ts), and listing and fetching a checklist is a
 * lookup, which is what `search` is.
 */

/** What a built-in playbook is called, as the Record panel's buttons say it. */
const BUILTIN_NAMES: Record<string, { en: string; zh: string }> = {
  "contract-risk": { en: "Contract Risk Review", zh: "合同风险审查" },
  "financial-figures": { en: "Financial Key Figures", zh: "财务关键数据" },
  "paper-critique": { en: "Academic Paper Critique", zh: "学术论文评审" },
};

/** The interface language, as `main.tsx` set it on the document. */
function uiLocale(): string {
  return typeof document !== "undefined" && document.documentElement.lang === "zh-CN" ? "zh-CN" : "en";
}

interface Entry {
  id: string;
  name: string;
  items: number;
  kind: "built-in" | "saved";
  playbook: Playbook;
}

async function entries(locale: string): Promise<Entry[]> {
  const zh = locale === "zh-CN";
  const builtIn = BUILTIN_PLAYBOOKS.map((pb) => ({
    id: pb.id,
    name: (zh ? BUILTIN_NAMES[pb.id]?.zh : BUILTIN_NAMES[pb.id]?.en) ?? pb.id,
    items: pb.items.length,
    kind: "built-in" as const,
    playbook: pb,
  }));
  const saved: Entry[] = [];
  for (const c of await loadChecklists().catch(() => [])) {
    const playbook = parseCustomPlaybook(c.text, c.name, locale);
    if (playbook) saved.push({ id: c.id, name: c.name, items: playbook.items.length, kind: "saved", playbook });
  }
  return [...builtIn, ...saved];
}

/**
 * With no query, the list: id, name, item count, built-in or the reader's.
 * With one, the checklist it names (by id, or by words of its name) and how to
 * run it — the same instructions the Record panel's button sends, the reader's
 * own lists fenced as data.
 */
export async function searchChecklists(query: string | undefined, locale = uiLocale()) {
  const all = await entries(locale);
  if (!query) return { checklists: all.map(({ id, name, items, kind }) => ({ id, name, items, kind })) };
  const q = query.trim().toLowerCase();
  const found =
    all.find((e) => e.id.toLowerCase() === q) ??
    all.find((e) => e.name.toLowerCase() === q) ??
    all.find((e) => e.name.toLowerCase().includes(q) || q.includes(e.name.toLowerCase()));
  if (!found) {
    return { checklists: all.map(({ id, name, items, kind }) => ({ id, name, items, kind })), notFound: query };
  }
  return { checklist: { id: found.id, name: found.name, kind: found.kind }, run: buildPlaybookPrompt(found.playbook, locale) };
}
