import { useEffect, useMemo, useState } from "react";
import type { UIMessage } from "ai";
import { useI18n } from "../i18n";
import type { CommandItem } from "../lib/commands";
import { requestOpenDocSearch } from "../lib/events";
import { visibleText } from "../lib/conversation-search";
import { extractCitations } from "../lib/citations";
import { keepAnswer } from "../lib/keep-answer";
import { recordCommand } from "../lib/onboarding-hints";
import { previewNextPage, previewPrevPage } from "../lib/preview-actions";
import { modKey } from "../lib/shortcut-display";
import { isOverlayOpen } from "../lib/overlay-state";
import { isTypingTarget } from "../lib/shortcut-guards";

interface UseAppCommandsOptions {
  activeDocName: string | null;
  /** The open document's path, for keeping the latest answer to its record. */
  activeDocPath?: string | null;
  messages: UIMessage[];
  busy: boolean;
  agentOpen: boolean;
  totalPages: number;
  onOpenDocument: () => void;
  onOpenSettings: () => void;
  onToggleAgent: () => void;
  /** Zen: chrome out of the way, the page alone. */
  onToggleZen: () => void;
  onClearChat: () => void;
  onStop: () => void;
  /** Open the one export dialog (16.0). */
  onOpenExport: () => void;
  /** The core loop (v32): the Record, Keep the latest answer (`onKept` gets how many entries), the report. */
  onOpenRecord: () => void;
  onKept?: (count: number) => void;
  onExportReport: () => void | Promise<void>;
  canExportReport: boolean;
}

/** The last message, if it is a settled answer citing a page here; an unanswered question has none. */
export function latestKeepableAnswer(messages: UIMessage[], busy: boolean, totalPages: number): { messageId: string; markdown: string } | null {
  if (busy) return null;
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return null;
  const markdown = visibleText(last).trim();
  if (!markdown) return null;
  const cites = extractCitations(markdown).some((c) => c.pages.some((n) => n >= 1 && n <= totalPages));
  return cites ? { messageId: last.id, markdown } : null;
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
  messages,
  busy,
  agentOpen,
  totalPages,
  onOpenDocument,
  onOpenSettings,
  onToggleAgent,
  onToggleZen,
  onClearChat,
  onStop,
  onOpenExport,
  onOpenRecord,
  onKept,
  onExportReport,
  canExportReport,
}: UseAppCommandsOptions) {
  const { t } = useI18n();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const mod = modKey();
  const latest = useMemo(
    () => (activeDocName && activeDocPath ? latestKeepableAnswer(messages, busy, totalPages) : null),
    [activeDocName, activeDocPath, messages, busy, totalPages],
  );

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
        id: "export",
        label: t("commands.export"),
        section: "export",
        keywords: ["report", "pdf", "chat", "markdown", "save", "brief", "marks"],
        disabled: !activeDocName,
        run: wrapRun("export", onOpenExport),
      },
      {
        id: "export-report",
        label: t("commands.exportReport"),
        section: "export",
        keywords: ["report", "markdown", "findings", "marks", "md"],
        disabled: !activeDocName || !canExportReport || busy,
        run: wrapRun("export-report", onExportReport),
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
          onKept?.(await keepAnswer(activeDocPath, totalPages, latest.messageId, latest.markdown));
        }),
      },
      {
        id: "zen",
        label: t("commands.zen"),
        section: "view",
        shortcut: `${mod}\u21e7F`,
        keywords: ["zen", "focus", "immersive", "hide chrome"],
        disabled: !activeDocName,
        run: wrapRun("zen", onToggleZen),
      },
      {
        id: "clear-chat",
        label: t("commands.clearChat"),
        section: "agent",
        disabled: messages.length === 0 || busy,
        run: wrapRun("clear-chat", onClearChat),
      },
      {
        id: "stop",
        label: t("commands.stopGen"),
        section: "agent",
        disabled: !busy,
        run: wrapRun("stop", onStop),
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
      agentOpen,
      busy,
      canExportReport,
      latest,
      messages.length,
      mod,
      onClearChat,
      onExportReport,
      onKept,
      onOpenDocument,
      onOpenExport,
      onOpenRecord,
      onOpenSettings,
      onStop,
      onToggleAgent,
      t,
      totalPages,
    ],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;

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
      if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
        if (overlayOpen || !activeDocName) return;
        e.preventDefault();
        recordCommand("zen");
        onToggleZen();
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
  }, [paletteOpen, activeDocName, onOpenDocument, onToggleAgent, onToggleZen, onOpenSettings]);

  return { commands, paletteOpen, setPaletteOpen };
}
