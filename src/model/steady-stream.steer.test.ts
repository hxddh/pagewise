import { experimental_createSteering, simulateReadableStream } from "ai";
import { afterEach, describe, expect, it } from "vitest";
import { __resetRunSteeringForTests, openRunSteering, steerRun, waitingSteer } from "../lib/agent-steering";
import { restsAt, steadyStream } from "./steady-stream";

afterEach(() => __resetRunSteeringForTests());

describe("where an answer can stop for the reader (58.0)", () => {
  it.each([
    ["The fee is 5%. It is", 0, 14],
    ["费用为三期。第二", 0, 6],
    ["费用为 3.5 万元，另", 0, -1],
    ["It says 〔p3 \"Payment is due. The", 0, -1],
    ["```\nlet a = 1;\n", 0, -1],
    ['show {"marks": [1],\n', 0, -1],
  ])("%s", (text, from, at) => expect(restsAt(text, from)).toBe(at));
});

it("ends the step with its sentence once the reader has spoken, and drops the rest (58.0)", async () => {
  openRunSteering(experimental_createSteering());
  const deltas = ["The first ", "term is long. The ", "second is longer. ", "The third."];
  const chunks = [
    { type: "text-start", id: "t" },
    ...deltas.map((delta) => ({ type: "text-delta", id: "t", delta })),
    { type: "text-end", id: "t" },
    { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: {} },
  ];
  const { stream } = await steadyStream.wrapStream!({
    doStream: async () => ({ stream: simulateReadableStream({ chunks: chunks as never, chunkDelayInMs: 2 }) }),
    params: { prompt: [] },
    model: {} as never,
  } as never);
  let text = "";
  const kinds: string[] = [];
  const reader = stream.getReader();
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    kinds.push(r.value.type);
    if (r.value.type === "text-delta") text += r.value.delta;
    if (text === "The first ") steerRun("only the third");
  }
  expect(waitingSteer()).toEqual(["only the third"]);
  expect(text).toBe("The first term is long.");
  expect(kinds.slice(-2)).toEqual(["text-end", "finish"]);
});
