import { useEffect, useMemo, useState } from "react";
import type { UIMessage } from "ai";
import { useI18n } from "../i18n";
import type { CommandItem } from "../lib/commands";
import { requestOpenDocSearch } from "../lib/events";
import { visibleText } from "../lib/conversation-search";
import { keepPagesFor } from "../lib/keep-pages";

/**
 * `keepAnswer`, loading the verification engine it runs on first use rather
 * than at boot (42.x). Outside the hook: the compiler does not lower `import()`.
 */
async function keepAnswerLazily(
  ...args: Parameters<typeof import("../lib/keep-answer").keepAnswer>
): ReturnType<typeof import("../lib/keep-answer").keepAnswer> {
  const { keepAnswer } = await import("../lib/keep-answer");
  return keepAnswer(...args);
}
import { recordCommand } from "../lib/onboarding-hints";
import { previewNextPage, previewPrevPage, runPreviewAction } from "../lib/preview-actions";
import { modKey } from "../lib/shortcut-display";
import { isOverlayOpen } from "../lib/overlay-state";
import { isTypingTarget } from "../lib/shortcut-guards";
import { isCommandKey } from "../lib/shortcut-display";

interface UseAppCommandsOptions {
  activeDocName: string | null;
  /** The open document's path, for keeping the latest answer to its record. */
  activeDocPath?: string | null;
  /** A PDF can be printed; an image cannot. */
  activeDocIsPdf?: boolean;
  messages: UIMessage[];
  busy: boolean;
  agentOpen: boolean;
  totalPages: number;
  onOpenDocument: () => void;
  onOpenSettings: () => void;
  onToggleAgent: () => void;
  onClearChat: () => void;
  /** Print (39.0): the open PDF to the system viewer, from ⌘P / Ctrl+P too. */
  onPrint?: () => void;
  /** Open the one export dialog (16.0). */
  onOpenExport: () => void;
  /** The core loop (v32): the Record, Keep the latest answer (`onKept` gets how many entries), the report. */
  onOpenRecord: () => void;
  onKept?: (count: number) => void;
}

/** The last message, if it is a settled answer citing a page here; an unanswered question has none. */
export function latestKeepableAnswer(
  messages: UIMessage[],
  busy: boolean,
  totalPages: number,
): { messageId: string; markdown: string; parts: UIMessage["parts"] } | null {
  if (busy) return null;
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return null;
  const markdown = visibleText(last).trim();
  if (!markdown) return null;
  // The same pages the panel's Keep anchors to (keep-answer.ts): cited, read or looked at.
  return keepPagesFor(markdown, last.parts, totalPages).length > 0 ? { messageId: last.id, markdown, parts: last.parts } : null;
}

function wrapRun(id: string, run: () => void | Promise<void>): () => void | Promise<void> {
  return () => {
    recordCommand(id);
    return run();
  };
}

export function useAppCommands({
  activeDocName,
  activeDocPath = null,
  activeDocIsPdf = false,
  messages,
  busy,
  agentOpen,
  totalPages,
  onOpenDocument,
  onOpenSettings,
  onToggleAgent,
  onClearChat,
  onPrint,
  onOpenExport,
  onOpenRecord,
  onKept,
}: UseAppCommandsOptions) {
  const { t } = useI18n();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const mod = modKey();
  const latest = useMemo(
    () => (activeDocName && activeDocPath ? latestKeepableAnswer(messages, busy, totalPages) : null),
    [activeDocName, activeDocPath, messages, busy, totalPages],
  );

  // Every row of ⋯ is here too (39.0), so the palette is the one place that has everything:
  // ⋯ keeps only what has no other home on screen.
  const commands = useMemo<CommandItem[]>(
    () => [
      {
        id: "open",
        label: t("commands.openDoc"),
        section: "file",
        shortcut: `${mod}O`,
        keywords: ["file", "pdf"],
        run: wrapRun("open", onOpenDocument),
      },
      {
        id: "search-doc",
        label: t("commands.searchDoc"),
        section: "document",
        shortcut: `${mod}F`,
        keywords: ["find"],
        disabled: !activeDocName,
        run: wrapRun("search-doc", () => requestOpenDocSearch()),
      },
      {
        id: "print",
        label: t("commands.print"),
        section: "file",
        shortcut: `${mod}P`,
        keywords: ["print", "paper", "viewer"],
        disabled: !activeDocName || !activeDocIsPdf || !onPrint,
        run: wrapRun("print", () => onPrint?.()),
      },
      {
        id: "region",
        label: t("marks.regionMode"),
        section: "document",
        keywords: ["region", "box", "figure", "area", "keep"],
        disabled: !activeDocName,
        run: wrapRun("region", () => void runPreviewAction("toggleRegion")),
      },
      {
        id: "export",
        label: t("commands.export"),
        section: "export",
        keywords: ["report", "pdf", "chat", "markdown", "save", "brief", "marks"],
        disabled: !activeDocName,
        run: wrapRun("export", onOpenExport),
      },
      {
        id: "record",
        label: t("record.tabRecord"),
        section: "document",
        keywords: ["findings", "marks", "notes", "evidence", "ledger"],
        disabled: !activeDocName,
        run: wrapRun("record", onOpenRecord),
      },
      {
        id: "keep-latest",
        label: t("commands.keepLatest"),
        section: "agent",
        keywords: ["keep", "record", "answer", "save", "finding"],
        disabled: !latest,
        run: wrapRun("keep-latest", async () => {
          if (!latest || !activeDocPath) return;
          onKept?.(await keepAnswerLazily(activeDocPath, totalPages, latest.messageId, latest.markdown, latest.parts));
        }),
      },
      {
        id: "clear-chat",
        label: t("commands.clearChat"),
        section: "agent",
        disabled: messages.length === 0 || busy,
        run: wrapRun("clear-chat", onClearChat),
      },
      {
        id: "toggle-agent",
        label: agentOpen ? t("commands.toggleAgent") : t("commands.showAgent"),
        section: "view",
        shortcut: `${mod}\\`,
        disabled: !activeDocName,
        run: wrapRun("toggle-agent", onToggleAgent),
      },
      {
        id: "settings",
        label: t("commands.openSettings"),
        section: "app",
        shortcut: `${mod},`,
        run: wrapRun("settings", onOpenSettings),
      },
    ],
    [
      activeDocName,
      activeDocPath,
      activeDocIsPdf,
      agentOpen,
      busy,
      latest,
      messages.length,
      mod,
      onClearChat,
      onKept,
      onOpenDocument,
      onOpenExport,
      onOpenRecord,
      onOpenSettings,
      onPrint,
      onToggleAgent,
      t,
      totalPages,
    ],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = isCommandKey(e);

      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }

      if (paletteOpen) return;

      // When another overlay (settings drawer, library, confirm, etc.) is open,
      // global document/agent shortcuts must not fire underneath it. (Cmd+, to
      // open settings and Escape handling remain fine.)
      const overlayOpen = isOverlayOpen();

      if (mod && e.key.toLowerCase() === "o") {
        if (overlayOpen) return;
        e.preventDefault();
        recordCommand("open");
        void onOpenDocument();
      }
      if (mod && e.key === "\\") {
        if (overlayOpen) return;
        e.preventDefault();
        if (activeDocName) {
          recordCommand("toggle-agent");
          onToggleAgent();
        }
      }
      // Print (39.0): ⌘P / Ctrl+P. On Windows WebView2's own print is off (lib.rs), so the key
      // arrives here and nowhere else; on macOS the File menu's item has the same accelerator.
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
        if (overlayOpen || !activeDocName) return;
        e.preventDefault();
        if (activeDocIsPdf && onPrint) {
          recordCommand("print");
          onPrint();
        }
        return;
      }
      if (mod && e.key === ",") {
        e.preventDefault();
        recordCommand("settings");
        onOpenSettings();
      }
      // Listed in the shortcuts since they were added, and handled nowhere until
      // 16.0 (B18). Off the palette since v32: a key, not a command to look up.
      if (mod && !e.shiftKey && !e.altKey && (e.key === "[" || e.key === "]")) {
        if (overlayOpen || !activeDocName || isTypingTarget(e.target)) return;
        e.preventDefault();
        if (e.key === "[") previewPrevPage();
        else previewNextPage();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [paletteOpen, activeDocName, activeDocIsPdf, onOpenDocument, onToggleAgent, onOpenSettings, onPrint]);

  return { commands, paletteOpen, setPaletteOpen };
}
