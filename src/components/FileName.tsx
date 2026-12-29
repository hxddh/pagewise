import { cutName } from "../lib/name-cut";

/**
 * A file name that gives up its middle where there is no room for all of it (57.0). The name itself stays whole, for a
 * screen reader and for whoever looks it up; what is drawn is its two parts.
 */
export function FileName({ name }: { name: string }) {
  const cut = cutName(name);
  if (!cut) return <span className="file-name file-name-short">{name}</span>;
  return (
    <span className="file-name">
      <span className="sr-only">{name}</span>
      <span className="file-name-start" data-text={cut.start} aria-hidden />
      <span className="file-name-end" data-text={cut.end} aria-hidden />
    </span>
  );
}
