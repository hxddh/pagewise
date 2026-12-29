import { useLayoutEffect, useRef } from "react";
import { characters, cutName } from "../lib/name-cut";

/**
 * A file name that gives up its middle where there is no room for all of it (57.0). The name itself stays whole, for a
 * screen reader and for whoever looks it up, and keeps its room; over it, what fits is drawn, its two parts together:
 * an ellipsis the browser places leaves up to a character's width before the end, a hole in a Chinese name.
 */
export function FileName({ name }: { name: string }) {
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const cut = cutName(name);
    const node = box.current;
    if (!node) return;
    const fit = () => {
      const room = node.clientWidth;
      if (!cut || !room || node.scrollWidth <= room) return void delete node.dataset.cut;
      const pen = document.createElement("canvas").getContext("2d");
      const style = getComputedStyle(node);
      if (pen) pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const start = characters(cut.start);
      const drawn = (count: number) => `${start.slice(0, count).join("").trimEnd()}…${cut.end}`;
      let [least, most] = [1, start.length];
      while (least < most) {
        const middle = Math.ceil((least + most) / 2);
        if ((pen?.measureText(drawn(middle)).width ?? 0) <= room) least = middle;
        else most = middle - 1;
      }
      node.dataset.cut = drawn(least);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(fit);
    watch.observe(node);
    return () => watch.disconnect();
  }, [name]);
  return (
    <span ref={box} className="file-name">
      <span className="file-name-whole">{name}</span>
    </span>
  );
}
