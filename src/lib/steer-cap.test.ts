import { describe, expect, it } from "vitest";
import {
  beginSteerRun,
  MAX_STEER_NOTES,
  reclaimUndeliveredNotes,
  steerCurrentRun,
  takeSteerNotes,
} from "./agent-steer";

/**
 * MAX_STEER_NOTES is documented as "How many corrections one run will carry",
 * and useChatSend relies on steer() returning false once "the run has taken all
 * the corrections it will" to fall back to stop-and-restart. But the cap only
 * counts notes still *queued*: once prepareStep takes them, the count drops to
 * zero and the same run accepts four more, forever. Each delivered note also
 * raises runMaxSteps by up to 3 (agent.ts prepareStep), so the step ceiling
 * MAX_WHOLEDOC_STEPS ("so a runaway can't chain unbounded tool calls") is
 * unbounded too.
 */
describe("steer cap per run", () => {
  it("refuses a correction after the run has carried MAX_STEER_NOTES", () => {
    reclaimUndeliveredNotes();
    beginSteerRun(101);
    for (let i = 0; i < MAX_STEER_NOTES; i++) {
      expect(steerCurrentRun(`note ${i}`)).not.toBeNull();
      // delivered by the next prepareStep
      expect(takeSteerNotes(101)).toHaveLength(1);
    }
    expect(steerCurrentRun("one too many")).toBeNull();
    reclaimUndeliveredNotes();
  });
});
