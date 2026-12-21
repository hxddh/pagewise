import { describe, expect, it } from "vitest";
import en from "../i18n/locales/en.json";
import zhCN from "../i18n/locales/zh-CN.json";
import rust from "../../src-tauri/src/app_menu.rs?raw";
import { MENU_LABEL_KEYS, menuLabels } from "./useMenuLabels";

/** The macOS menu bar in the reader's language (v47 review). */
describe("the menu bar's labels", () => {
  it("are the keys the Rust side takes, no more and no fewer", () => {
    const block = rust.slice(rust.indexOf("pub const LABEL_KEYS"), rust.indexOf("];", rust.indexOf("pub const LABEL_KEYS")));
    const keys = [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]);
    expect(keys).toEqual([...MENU_LABEL_KEYS]);
  });

  it("are translated in both catalogs", () => {
    const lookup = (catalog: Record<string, Record<string, string>>) => (key: string) => {
      const [ns, id] = key.split(".") as [string, string];
      return catalog[ns]?.[id] ?? key;
    };
    const english = menuLabels(lookup(en as never));
    const chinese = menuLabels(lookup(zhCN as never));
    expect(english.file).toBe("File");
    expect(chinese.file).toBe("文件");
    for (const key of MENU_LABEL_KEYS) {
      expect(english[key], key).not.toBe(`nativeMenu.${key}`);
      expect(chinese[key], key).not.toBe(`nativeMenu.${key}`);
    }
  });
});
