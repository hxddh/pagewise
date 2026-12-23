import { memo } from "react";
import { FileImage, FileText, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { RecentFile } from "../lib/recent-files";
import { Button } from "./ui/Button";
import { EmptyState } from "./EmptyState";
import { ListRow } from "./ui/ListRow";

function formatOpenedAt(
  openedAt: number,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const deltaMs = Date.now() - openedAt;
  if (deltaMs < 60_000) return t("library.justNow");
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 60) return t("library.minutesAgo", { n: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return t("library.hoursAgo", { n: hours });
  const days = Math.floor(hours / 24);
  return t("library.daysAgo", { n: days });
}

/**
 * Where the file lives — the folder, never the file.
 *
 * This used to end with the path's last segment, which for a file path is the
 * filename the row already prints on the line above it. In the drawer's 229px
 * column that pushed the meta line onto two lines for an ordinary paper and
 * three for a long export — rows 52px and 64px tall against 40px, and every one
 * of those extra lines carried a name the reader could already read.
 *
 * Nothing is lost by dropping it: the row's `title` is the full path.
 */
function pathSummary(path: string): string {
  const dir = path.replace(/[/\\][^/\\]*$/, "");
  if (!dir) return path;
  const parts = dir.split(/[/\\]/);
  if (parts.length <= 2) return dir;
  return `…/${parts.slice(-2).join("/")}`;
}

/**
 * What the reader had when they left: where they were, what the record holds,
 * and how much of it is waiting on them. Empty for an entry written before
 * 12.0, or for a document opened and closed without reading.
 */
function progressSummary(
  file: RecentFile,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string[] {
  const out: string[] = [];
  if (file.lastPage && file.totalPages && file.lastPage > 1) {
    out.push(t("library.readTo", { page: file.lastPage, total: file.totalPages }));
  }
  if (file.findingCount) out.push(t("library.findingCount", { count: file.findingCount }));
  if (file.openCount) out.push(t("library.openCount", { count: file.openCount }));
  return out;
}

interface RecentFilesListProps {
  files: RecentFile[];
  layout: "welcome" | "drawer";
  limit?: number;
  activePath?: string | null;
  opening?: boolean;
  onOpen: (path: string) => void;
  onRemove?: (path: string) => void;
}

function RecentFilesListInner({
  files,
  layout,
  limit,
  activePath = null,
  opening = false,
  onOpen,
  onRemove,
}: RecentFilesListProps) {
  const { t } = useI18n();
  const items = limit != null ? files.slice(0, limit) : files;

  if (layout === "welcome") {
    if (items.length === 0) return null;
    return (
      <div className="welcome-recents">
        <h3 className="section-label">{t("sidebar.recent")}</h3>
        <div className="welcome-recent-grid">
          {items.map((file, i) => {
            const progress = progressSummary(file, t);
            const read = file.lastPage && file.totalPages ? file.lastPage / file.totalPages : 0;
            return (
              // raw-button: a row — name, meta and progress in their own layout; Button would flatten it
              <button
                key={file.path}
                type="button"
                className="welcome-recent-card"
                disabled={opening}
                title={file.path}
                onClick={() => onOpen(file.path)}
              >
                <span className="welcome-recent-name">{file.name.replace(/\.[^.]+$/, "")}</span>
                <span className="welcome-recent-when">{formatOpenedAt(file.openedAt, t)}</span>
                <span className="welcome-recent-meta">{progress.join(" · ") || pathSummary(file.path)}</span>
                {i === 0 && read > 0 && (
                  <span className="welcome-recent-progress" aria-hidden>
                    <span style={{ width: `${Math.round(read * 100)}%` }} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <EmptyState variant="inline" className="library-empty">
        <p>{t("library.emptyRecent")}</p>
        <p>{t("library.emptyRecentHint")}</p>
      </EmptyState>
    );
  }

  return (
    <ul className="library-list">
      {items.map((file) => {
        const active = file.path === activePath;
        const Icon = file.kind === "image" ? FileImage : FileText;
        return (
          <li key={file.path}>
            <ListRow
              className="library-item library-item-history"
              active={active}
              onClick={() => onOpen(file.path)}
              disabled={opening}
              title={file.path}
              label={
                <span className="library-name">
                  <Icon
                    size={14}
                    strokeWidth={1.75}
                    aria-hidden
                    style={{ display: "inline", verticalAlign: "-2px", marginRight: 6 }}
                  />
                  {file.name}
                </span>
              }
              meta={
                <>
                  <span className="library-meta">
                    {formatOpenedAt(file.openedAt, t)} · {pathSummary(file.path)}
                  </span>
                  {progressSummary(file, t).length > 0 && (
                    <span className="library-meta library-progress">
                      {progressSummary(file, t).join(" · ")}
                    </span>
                  )}
                </>
              }
            />
            {onRemove && (
              <Button
                variant="ghost"
                size="sm"
                icon
                className="library-remove"
                aria-label={t("library.remove")}
                title={t("library.remove")}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(file.path);
                }}
              >
                <X size={13} aria-hidden />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export const RecentFilesList = memo(RecentFilesListInner);
