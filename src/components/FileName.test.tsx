// @vitest-environment jsdom
/** Two versions of a long name can be told apart (57.0). */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FileName } from "./FileName";
import { cutName } from "../lib/name-cut";

afterEach(cleanup);

describe("cutName (57.0)", () => {
  it("keeps the end that tells versions apart, with the extension", () => {
    const [v2, v3] = ["v2", "v3"].map((v) => cutName(`Supply and maintenance agreement 2024 final ${v}.pdf`)!);
    expect(v2!.end).toBe("024 final v2.pdf");
    expect(v3!.end).toBe("024 final v3.pdf");
    expect(v2!.start + v2!.end).toBe("Supply and maintenance agreement 2024 final v2.pdf");
  });

  it("begins the end with a letter, not the space before it", () => {
    expect(cutName("Agreement with Hengyuan revision v2.pdf")!).toEqual({ start: "Agreement with Hengyuan ", end: "revision v2.pdf" });
  });

  it("leaves a short name alone", () => {
    expect(cutName("report.pdf")).toBeNull();
    expect(cutName("Annual report 24.pdf")).toBeNull();
  });

  it("takes fewer of the wider Chinese characters", () => {
    expect(cutName("设备采购与维护服务合同二〇二四年最终修订版本三.pdf")!.end).toBe("终修订版本三.pdf");
  });

  it("does not cut through a character of several code units", () => {
    const family = "👨‍👩‍👧";
    const cut = cutName(`${"a".repeat(10)}𠮷e\u0301${family}${"b".repeat(11)}.pdf`)!;
    expect(cut.end.startsWith(family)).toBe(true);
    expect(cut.start.endsWith("e\u0301")).toBe(true);
  });

  it("takes a dot in the name for an extension only when it is one", () => {
    expect(cutName("arXiv 2401.01234 with a long title")!.end).toBe("a long title");
  });
});

it("is read out whole, once", () => {
  const name = "Supply and maintenance agreement 2024 final v2.pdf";
  const view = render(
    <button type="button">
      <FileName name={name} />
    </button>,
  );
  expect(view.getByRole("button", { name }).textContent).toBe(name);
});
