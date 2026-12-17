import { useI18n } from "../i18n";
import { labelForPage } from "../lib/page-labels";
import type { DefinedTermEntry, TableCatalogEntry } from "../document/knowledge-graph";
import { ListRow } from "./ui/ListRow";

interface OutlineCatalogProps {
  tables: readonly TableCatalogEntry[];
  definitions: readonly DefinedTermEntry[];
  pageLabels?: string[];
  onPageSelect: (page: number) => void;
}

/**
 * Tables and defined terms under Contents (47.0).
 *
 * The assistant has had these since 42.0 — `outline` lists the tables and
 * `search` the definitions, both from the same zero-model knowledge graph —
 * and the reader had neither. They are two folded groups under the tree, not
 * entries in it: they are not chapters, the tree's keys and virtual rows are
 * about chapters, and a folded group costs one line until it is opened.
 */
export function OutlineCatalog({ tables, definitions, pageLabels, onPageSelect }: OutlineCatalogProps) {
  const { t } = useI18n();
  if (tables.length === 0 && definitions.length === 0) return null;
  const pageOf = (page: number) => labelForPage(pageLabels ?? null, page) ?? String(page);
  return (
    <div className="outline-catalog">
      {tables.length > 0 && (
        <details className="outline-catalog-group">
          <summary className="outline-catalog-summary">
            {t("preview.catalogTables")}
            <span className="outline-page">{tables.length}</span>
          </summary>
          {tables.map((table, i) => {
            const title = table.title?.trim() || t("preview.catalogTableOn", { page: pageOf(table.page) });
            const detail = [table.banner, table.columns.length > 0 ? table.columns.join(" · ") : undefined]
              .filter(Boolean)
              .join("\n");
            return (
              <ListRow
                key={`t-${table.page}-${i}`}
                className="outline-item"
                title={detail ? `${title}\n${detail}` : title}
                onClick={() => onPageSelect(table.page)}
                label={<span className="outline-title">{title}</span>}
                trailing={<span className="outline-page">{pageOf(table.page)}</span>}
              />
            );
          })}
        </details>
      )}
      {definitions.length > 0 && (
        <details className="outline-catalog-group">
          <summary className="outline-catalog-summary">
            {t("preview.catalogDefinitions")}
            <span className="outline-page">{definitions.length}</span>
          </summary>
          {definitions.map((def, i) => (
            <ListRow
              key={`d-${def.page}-${i}`}
              className="outline-item"
              title={def.snippet}
              onClick={() => onPageSelect(def.page)}
              label={<span className="outline-title">{def.term}</span>}
              trailing={<span className="outline-page">{pageOf(def.page)}</span>}
            />
          ))}
        </details>
      )}
    </div>
  );
}
