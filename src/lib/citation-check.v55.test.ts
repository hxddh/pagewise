import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ judged: 0 }));
vi.mock("./quantities", async (original) => {
  const real = await original<typeof import("./quantities")>();
  return { ...real, judgeFigures: (...args: Parameters<typeof real.judgeFigures>) => ((h.judged += 1), real.judgeFigures(...args)) };
});
import { withClaim, type CitationCheck } from "./citation-check";

const check = (passage: string): CitationCheck => ({ status: "located", path: "/a.pdf", page: 1, rects: [], passage });

it("holds a sentence to its passage once, however many ask, and anew for another sentence or check (55.0)", () => {
  const found = check("Payment is due within 30 days of the invoice.");
  const read = (claim: string, against = found) => withClaim(against, claim, "within 30 days", "/a.pdf");
  expect(read("Payment falls due after 45 days.")?.status).toBe("mismatch");
  const once = h.judged;
  expect(once).toBeGreaterThan(0);
  for (let i = 0; i < 5; i += 1) expect(read("Payment falls due after 45 days.")?.status).toBe("mismatch");
  expect(h.judged).toBe(once);
  expect(read("Payment falls due after 30 days.")?.status).toBe("located");
  expect(read("Payment falls due after 45 days.", check("Payment is due within 45 days."))?.status).toBe("located");
});
