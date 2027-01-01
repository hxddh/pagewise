// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseModelConfig } from "../src/model/store";
import { fixturePdf } from "./installed-app.mjs";
import { dataDir, localModel, marksOf, modelsFile, verdict } from "./installed-journey.mjs";

describe("what the installed app keeps (60.0)", () => {
  it("fails a release only when the renamed document was drawn and its mark is not with it", () => {
    expect(verdict(["a"], ["a", "b"], true)).toMatchObject({ ran: true, lost: false });
    // Taken in from the file again: a new mark, and the one kept is gone.
    expect(verdict(["a"], ["b"], true)).toMatchObject({ ran: true, lost: true });
    expect(verdict(["a"], [], true)).toMatchObject({ lost: true });
    expect(verdict(["a"], [], false)).toMatchObject({ ran: false, lost: false });
    expect(verdict([], [], true)).toMatchObject({ ran: false, lost: false });
  });

  it("reads the record by the document's name, whatever the system writes before it", () => {
    const text = JSON.stringify({ marks: { version: 2, docs: [
      { path: "D:\\a\\journey-renamed.pdf", marks: [{ id: "w" }] },
      { path: "/Users/runner/journey.pdf", marks: [{ id: "m" }] },
    ] } });
    expect(marksOf(text, "journey-renamed.pdf")).toEqual(["w"]);
    expect(marksOf(text, "journey.pdf")).toEqual(["m"]);
    expect(marksOf("", "journey.pdf")).toEqual([]);
    expect(marksOf('{"marks":{}}', "journey.pdf")).toEqual([]);
    expect(dataDir("darwin", {}, "/Users/r")).toContain("com.hxddh.pagewise");
  });

  it("gives the app a connection it accepts as it is", () => {
    const { models } = modelsFile(4321);
    expect(parseModelConfig(models)).toEqual(models);
  });

  it("answers as a model does, and says what it was asked", async () => {
    const model = await localModel();
    const reply = await fetch(`http://127.0.0.1:${model.port}/api/chat`, { method: "POST", body: JSON.stringify({ messages: [] }) });
    expect(await reply.text()).toMatch(/local model answered[^\n]*\n[^\n]*"done_reason":"stop"/);
    expect(model.asked).toHaveLength(1);
    model.close();
  });

  it("marks its document as the app's own export does", () => {
    expect(fixturePdf({ marked: true }).toString("latin1")).toContain("/NM (pagewise-");
    expect(fixturePdf().toString("latin1")).not.toContain("pagewise-");
  });
});
