/** The page's text layer once it is laid out, else null: what a highlight is measured on. */
export const activeTextLayer = (page: number) =>
  document.querySelector<HTMLElement>(`.pdf-page-slot[data-page="${page}"] .pdf-text-layer-active`);
