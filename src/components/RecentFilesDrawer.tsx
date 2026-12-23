import { memo, useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";
import { searchLibrary, type LibrarySearchHit } from "../lib/library-search";
import type { RecentFile } from "../lib/recent-files";
import { RecentFilesList } from "./RecentFilesList";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Input } from "./ui/Field";

interface RecentFilesDrawerProps {
  open: boolean;
  recentFiles: RecentFile[];
  activePath: string | null;
  opening?: boolean;
  onClose: () => void;
  onOpenFile: () => void;
  onOpenRecent: (path: string, page?: number) => void;
  onRemoveRecent: (path: string) => void;
}

function RecentFilesDrawerInner({
  open,
  recentFiles,
  activePath,
  opening = false,
  onClose,
  onOpenFile,
  onOpenRecent,
  onRemoveRecent,
}: RecentFilesDrawerProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<LibrarySearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const requestClose = useCallback(() => onClose(), [onClose]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHits([]);
      setSearching(false);
    }
  }, [open]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!open || trimmed.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      void searchLibrary(trimmed, 24).then(
        (res) => {
          if (!cancelled) {
            setHits(res);
            setSearching(false);
          }
        },
        () => {
          if (!cancelled) {
            setHits([]);
            setSearching(false);
          }
        },
      );
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const handleOpenRecent = (path: string, page?: number) => {
    onClose();
    onOpenRecent(path, page);
  };

  const showingSearch = query.trim().length >= 2;

  return (
    <Modal
      open={open}
      onClose={requestClose}
      overlayClassName="library-drawer-root"
      className="library-drawer"
      ariaLabel={t("sidebar.library")}
    >
      <header className="library-drawer-header">
        <h2>{t("sidebar.library")}</h2>
        <Button
          variant="ghost" size="md" icon
          onClick={requestClose}
          aria-label={t("library.close")}
        >
          <X size={16} />
        </Button>
      </header>

      <Button
        variant="primary" size="md" className="library-drawer-open"
        onClick={() => {
          onClose();
          onOpenFile();
        }}
        disabled={opening}
      >
        {opening ? t("sidebar.opening") : t("sidebar.openDocument")}
      </Button>

      <div className="library-search-wrap">
        <Input
          type="search"
          size="sm"
          className="library-search-input"
          value={query}
          placeholder={t("library.searchPlaceholder")}
          aria-label={t("library.searchPlaceholder")}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>

      <div className="library-drawer-body document-library">
        {showingSearch ? (
          <>
            <p className="section-label">
              {searching ? t("library.searching") : t("library.searchResults", { count: hits.length })}
            </p>
            {hits.length === 0 && !searching ? (
              <p className="library-search-empty">{t("library.searchNoMatch")}</p>
            ) : (
              <ul className="library-search-list">
                {hits.map((hit) => (
                  <li key={`${hit.path}#${hit.page}#${hit.source}`}>
                    {/* raw-button: a multi-line library search hit card inside the drawer */}
                    <button
                      type="button"
                      className="choice library-search-hit"
                      onClick={() => handleOpenRecent(hit.path, hit.page)}
                    >
                      <span className="library-search-hit-head">
                        <span className="choice-title library-search-hit-name">{hit.name}</span>
                        <span className="choice-note">
                          {t(`library.hitSource.${hit.source}`)} · {t("library.pageShort", { page: hit.page })}
                        </span>
                      </span>
                      <span className="choice-note library-search-hit-snippet">{hit.snippet}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <>
            <p className="section-label">{t("sidebar.recent")}</p>
            <RecentFilesList
              files={recentFiles}
              layout="drawer"
              activePath={activePath}
              opening={opening}
              onOpen={(path) => handleOpenRecent(path)}
              onRemove={onRemoveRecent}
            />
          </>
        )}
      </div>
    </Modal>
  );
}

export const RecentFilesDrawer = memo(RecentFilesDrawerInner);
