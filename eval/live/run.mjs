#!/usr/bin/env node
/**
 * Ask a real model the evaluation's questions, through the app as it ships.
 *
 *   npm run dev                                  # in one shell
 *   npm run eval                                 # once, to extract the corpus
 *   PW_EVAL_BASE_URL=https://api.openai.com/v1 \
 *   PW_EVAL_API_KEY=sk-… PW_EVAL_MODEL=gpt-4o-mini \
 *   npm run eval:live -- --docs=contract-zh,paper-en --limit=10 --repeat=3
 *
 * Then `npm run eval` scores every recording under eval/out/live/.
 *
 * Flags: --docs=a,b and --kinds=list,none filter the questions; --limit=N
 * keeps N of them, taken round-robin across kinds so a short run still
 * covers every kind; --repeat=N asks each question N times (24.0), because
 * one sample of a sampled model says little — the baseline is three.
 *
 * WHY THROUGH THE APP. The agent is not a function that can be called: its
 * system prompt, tools, read budget, record note and citation feedback are
 * assembled across a dozen modules at send time, and a harness that rebuilt
 * that assembly would measure the harness. So this drives the real UI in
 * Chromium, with the Tauri shell mocked from `eval/extract`'s output for the
 * document — its page text AND its text runs, so citations are checked
 * against the same runs the desktop app would use — and forwards the app's
 * model requests to the provider named in the environment.
 *
 * With no API key it runs a scripted model instead, which cites the right
 * page correctly once and a wrong quote once, so the whole path — stream,
 * chips, recording, scoring — can be checked without spending anything.
 *
 * The key is read from the environment only, sent only to PW_EVAL_BASE_URL,
 * and never written to a recording.
 */
import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { installTauriMock } from "../../scripts/ui-harness/tauri-mock.mjs";
import { QUESTIONS, answerWordings } from "../questions.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
/**
 * `PW_EVAL_PROVIDER=ollama` (39.0): the app set up for a local Ollama, as a
 * reader would — its own request shaping and reading budgets — against
 * PW_EVAL_BASE_URL (default http://localhost:11434/v1). No key is needed.
 */
const OLLAMA = process.env.PW_EVAL_PROVIDER === "ollama";
const BASE = (process.env.PW_EVAL_BASE_URL ?? (OLLAMA ? "http://localhost:11434/v1" : "https://api.openai.com/v1")).replace(/\/+$/, "");
const KEY = process.env.PW_EVAL_API_KEY ?? (OLLAMA ? "ollama" : "");
const MODEL = process.env.PW_EVAL_MODEL ?? (KEY ? "gpt-4o-mini" : "scripted");
const SCRIPTED = !KEY;
const OPENAI_BACKEND = !SCRIPTED && new URL(BASE).hostname === "api.openai.com";
const APP = process.env.PW_EVAL_APP ?? "http://localhost:1420/";
const PER_QUESTION_MS = Number(arg("timeout") ?? 240_000);
const REPEAT = Math.max(1, Number(arg("repeat") ?? 1));

const docsFilter = arg("docs")?.split(",").filter(Boolean);
const kindsFilter = arg("kinds")?.split(",").filter(Boolean);
const limit = Number(arg("limit") || (SCRIPTED ? 3 : Infinity));
const questions = roundRobinByDocAndKind(
  QUESTIONS.filter((q) => (!docsFilter?.length || docsFilter.includes(q.doc)) && (!kindsFilter?.length || kindsFilter.includes(q.kind))),
).slice(0, limit);

/**
 * Interleave questions across both documents and kinds (40.0): `--docs=a,b,c
 * --limit=12` covers all three documents and every kind rather than taking all
 * 12 from the first document.
 */
function roundRobinByDocAndKind(qs) {
  const byDoc = new Map();
  for (const q of qs) byDoc.set(q.doc, [...(byDoc.get(q.doc) ?? []), q]);
  const perDoc = [...byDoc.values()].map((docQs) => {
    const byKind = new Map();
    for (const q of docQs) byKind.set(q.kind, [...(byKind.get(q.kind) ?? []), q]);
    const list = [];
    for (let i = 0; list.length < docQs.length; i += 1) {
      for (const bucket of byKind.values()) if (i < bucket.length) list.push(bucket[i]);
    }
    return list;
  });
  const out = [];
  for (let i = 0; out.length < qs.length; i += 1) {
    for (const list of perDoc) if (i < list.length) out.push(list[i]);
  }
  return out;
}

const outDir = join(root, "eval/out/live");
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const outFile = arg("out") ?? join(outDir, `${MODEL.replace(/[^\w.-]+/g, "_")}-${stamp}.jsonl`);

function pdfFor(doc) {
  for (const dir of ["eval/corpus", "eval/corpus/fetched", "eval/corpus/long"]) {
    const f = join(root, dir, `${doc}.pdf`);
    if (existsSync(f)) return f;
  }
  return null;
}

function dumpFor(doc) {
  const f = join(root, "eval/out", `${doc}.dump.json`);
  if (!existsSync(f)) throw new Error(`${f} is missing — run \`npm run eval\` first to extract the corpus.`);
  return JSON.parse(readFileSync(f, "utf8"));
}

/** The document the mocked shell reports, and the runs of every page. */
function mockDocument(dump) {
  const doc = {
    page_count: dump.page_count,
    title: dump.title ?? null,
    pages: dump.pages.map((p) => ({
      page: p.page,
      text: p.text,
      needs_vision: p.needs_vision,
      has_table: p.has_table ?? /\n\|/.test(p.text),
    })),
    outline: dump.outline ?? [],
    structure_outline: dump.structure_outline ?? [],
    links: dump.links ?? [],
    figures: dump.figures ?? [],
  };
  const runsByPage = Object.fromEntries(dump.pages.map((p) => [p.page, p.items]));
  return { doc, runsByPage };
}

// ---- the scripted model, for a run with no key --------------------------------

const chunk = (d, f = null) =>
  `data: ${JSON.stringify({ id: "s", object: "chat.completion.chunk", created: 1, model: "scripted",
    choices: [{ index: 0, delta: d, finish_reason: f }] })}\n\n`;
const toolCallSse = (name, args) =>
  chunk({ role: "assistant", tool_calls: [{ index: 0, id: `t${Math.floor(Math.random() * 1e6)}`, type: "function",
    function: { name, arguments: JSON.stringify(args) } }] }) + chunk({}, "tool_calls") + "data: [DONE]\n\n";
const answerSse = (t) => chunk({ role: "assistant", content: t }) + chunk({}, "stop") + "data: [DONE]\n\n";

/**
 * The scripted model, per kind (24.0). It exercises every path the scorer
 * reads rather than imitating a good model: a lookup cites its page once
 * correctly and once with a quote that is on no page (a fabricated citation);
 * a list or cross-page answer cites every wording on its own page and states
 * the facts; a "none" answer says the document does not say, citing nothing.
 * A cross-page question searches twice, so a step carries a second tool call.
 */
function scriptedReply(step, q, dump) {
  const wordings = answerWordings(q);
  const searches = q.kind === "crossPage" ? [q.query, wordings[1] ?? q.query] : [q.query];
  if (step <= searches.length) return toolCallSse("search", { query: searches[step - 1] });
  const squash = (s) => s.normalize("NFKC").toLowerCase().replace(/[\s\-­‐-—'"‘’“”]/g, "");
  const pageOf = (w) => dump.pages.find((p) => squash(p.text).includes(squash(w)))?.page ?? 1;
  const zh = /[\u4e00-\u9fff]/.test(q.question);
  if (q.kind === "none") {
    return answerSse(zh ? "文档中没有提到这一点。" : "The document does not say.");
  }
  const facts = (q.facts ?? []).map((f) => (Array.isArray(f) ? f[0] : f));
  const stated = facts.length ? (zh ? `要点：${facts.join("、")}。` : ` In short: ${facts.join(", ")}.`) : "";
  if (q.kind === "list" || q.kind === "crossPage") {
    return answerSse(wordings.map((w) => `${w}〔p${pageOf(w)} "${w}"〕`).join(zh ? "；" : "; ") + (zh ? "。" : ". ") + stated);
  }
  const page = pageOf(q.answer);
  return answerSse(
    `From the document: ${q.answer}〔p${page} "${q.answer}"〕. ` +
      `It does not say the moon is made of cheese〔p${page} "the moon is made of cheese"〕.` +
      stated,
  );
}

// ---- one question ----------------------------------------------------------------

/** The assistant text an SSE body carries. */
/**
 * The JSON events of an OpenAI-style stream. The SSE format allows `data:`
 * with or without a space after it, and providers differ (31.0: GitHub
 * Models' replies were never read as finished, and every question timed out).
 */
function sseEvents(body) {
  const events = [];
  for (const line of body.split("\n")) {
    const m = /^data:\s?(.*)$/.exec(line.trimEnd());
    if (!m || m[1] === "[DONE]") continue;
    try {
      events.push(JSON.parse(m[1]));
    } catch {
      /* a keep-alive or a partial line */
    }
  }
  return events;
}

/*
 * Each reader takes both stream shapes (36.0): Chat Completions chunks
 * (`choices[0].delta`) and Responses API events (`type: "response.*"`), which
 * is what the app sends to api.openai.com since it moved to the Responses API.
 */
function textOfSse(body) {
  return sseEvents(body)
    .map((j) =>
      j.type === "response.output_text.delta"
        ? (j.delta ?? "")
        : (j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.message?.content ?? ""),
    )
    .join("");
}

function toolNamesOfSse(body) {
  return sseEvents(body).flatMap((j) =>
    j.type === "response.output_item.done"
      ? j.item?.type === "function_call" && j.item.name ? [j.item.name] : []
      : (j.choices?.[0]?.delta?.tool_calls ?? []).map((c) => c.function?.name).filter(Boolean),
  );
}

function usageOfSse(body) {
  return sseEvents(body).reduce((usage, j) => j.response?.usage ?? j.usage ?? usage, null);
}

/** A Responses API stream's end, in Chat Completions' finish_reason words. */
function responsesFinish(j) {
  if (j.type === "response.completed") {
    return (j.response?.output ?? []).some((o) => o.type === "function_call") ? "tool_calls" : "stop";
  }
  if (j.type === "response.incomplete") return "length";
  if (j.type === "response.failed" || j.type === "error") return "error";
  return null;
}

/**
 * Why the model stopped, read from the events rather than matched as text.
 * Anything but a tool call ends the turn; a reply with no reason at all is
 * reported, so a provider's odd stream is seen instead of timing out.
 */
function finishOfSse(body) {
  return sseEvents(body).reduce((reason, j) => responsesFinish(j) ?? j.choices?.[0]?.finish_reason ?? reason, null);
}

/**
 * Forward one model request, waiting out rate limits (24.0). GitHub Models'
 * free tier answers 429 after a handful of requests a minute; a run of 360
 * answers would otherwise record mostly errors. Retry-After is honoured when
 * given, else the wait doubles from 10 s, and the whole wait stays inside the
 * question's own timeout.
 */
const OPENAI_CACHE_BREAKPOINT_MODEL = /^gpt-(?:5\.[6-9]|[6-9])(?:$|[-.])/i;

function sanitizeEvalRequestBody(body, model) {
  if (!OPENAI_CACHE_BREAKPOINT_MODEL.test(model)) {
    if (Array.isArray(body.messages)) {
      for (const m of body.messages) {
        if (m && typeof m === "object") delete m.prompt_cache_breakpoint;
      }
    }
    delete body.prompt_cache_breakpoint;
  }
}

/** The context the app asked Ollama for, as sent (39.0: whether `/v1` honours it is checked below). */
let sentNumCtx = null;

async function forward(route, body, deadline, path = "/chat/completions") {
  let attempt = 0;
  for (let wait = 2_000; ; wait = Math.min(60_000, wait * 2)) {
    attempt += 1;
    let res;
    try {
      res = await route.fetch({
        url: `${BASE}${path}`,
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        postData: JSON.stringify(body),
        timeout: Math.max(1_000, deadline - Date.now()),
      });
    } catch (err) {
      if (attempt >= 5 || Date.now() + wait > deadline) throw err;
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    const status = res.status();
    if (status !== 429 && status < 500) return res;
    const baseWait = status === 429 ? Math.max(10_000, wait) : wait;
    const after = Number(res.headers()["retry-after"]) * 1000 || baseWait;
    if (attempt >= 5 || Date.now() + after > deadline) return res;
    process.stderr.write(`  HTTP ${status}; waiting ${Math.round(after / 1000)} s\n`);
    await new Promise((r) => setTimeout(r, after));
  }
}

async function ask(browser, q, run) {
  const pdf = pdfFor(q.doc);
  if (!pdf) return null;
  const dump = dumpFor(q.doc);
  const { doc, runsByPage } = mockDocument(dump);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await context.newPage();
  await p.addInitScript(installTauriMock, {
    pdfB64: readFileSync(pdf).toString("base64"),
    apiKey: "sk-eval-placeholder",
    doc,
    runsByPage,
    files: {
      // One connection and the assistant role on it (docs/MODEL-CONFIG.md).
      // Against OpenAI itself the app takes the Responses API, as it ships;
      // any other backend (GitHub Models, a proxy) and the scripted replies
      // speak Chat Completions, so the app is pointed there instead (36.0).
      "models.json": {
        models: {
          version: 1,
          connections: [
            {
              id: "c_evalrun",
              kind: OLLAMA ? "ollama" : "openai",
              label: OLLAMA ? "Ollama" : "OpenAI",
              baseURL: OPENAI_BACKEND ? "https://api.openai.com/v1" : SCRIPTED ? "https://scripted.invalid/v1" : BASE,
            },
          ],
          roles: {
            assistant: { connection: "c_evalrun", model: SCRIPTED ? "gpt-4o" : MODEL, reasoning: "auto", verbosity: "auto" },
            vision: null,
            quick: null,
          },
        },
      },
    },
  });
  await p.addInitScript((x) => { window.__HARNESS_OPEN_PATH__ = x; }, pdf);

  const steps = [];
  const deadline = Date.now() + PER_QUESTION_MS;
  let lastFinish = null;
  let citationFixesApplied = 0;
  let inFlight = 0;
  let settleTimer = null;
  let answered = null;
  const done = new Promise((resolve) => (answered = resolve));
  const scheduleSettle = () => {
    if (settleTimer) clearTimeout(settleTimer);
    // An answer with bad citations triggers a follow-up correction step within
    // a couple hundred ms; wait for the run to go quiet before concluding (40.0).
    settleTimer = setTimeout(() => {
      if (inFlight === 0 && lastFinish) answered(lastFinish);
    }, 3_000);
  };
  // The app's own side calls — the second reading (50.0) — are not streamed, and not steps of the
  // answer: taken for one, a finished answer was recorded as a failure.
  const sideCalls = new Set();
  const sideCall = async (route, body) => {
    try {
      if (SCRIPTED) {
        const message = { role: "assistant", content: "1S" };
        await route.fulfill({ json: { id: "s", object: "chat.completion", created: 1, model: "scripted", choices: [{ index: 0, message, finish_reason: "stop" }] } });
        return;
      }
      const responses = route.request().url().endsWith("/responses");
      const res = await forward(route, { ...body, model: MODEL }, deadline, responses ? "/responses" : "/chat/completions");
      await route.fulfill({ status: res.status(), headers: { "content-type": "application/json" }, body: await res.text() });
    } catch {
      await route.abort().catch(() => {});
    }
  };
  await p.route(/\/(chat\/completions|responses)$/, async (route) => {
    const asked = route.request().postDataJSON();
    if (!asked.stream) {
      const call = sideCall(route, asked);
      sideCalls.add(call);
      return call;
    }
    if (lastFinish) citationFixesApplied += 1;
    inFlight += 1;
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    try {
      const body = route.request().postDataJSON();
      const responses = route.request().url().endsWith("/responses");
      const step = steps.length + 1;
      let sse;
      if (SCRIPTED) {
        sse = scriptedReply(step, q, dump);
      } else {
        body.model = MODEL;
        if (!responses) {
          body.stream_options = { include_usage: true };
          sanitizeEvalRequestBody(body, MODEL);
        }
        if (OLLAMA && body.options?.num_ctx) sentNumCtx = body.options.num_ctx;
        let res;
        try {
          res = await forward(route, body, deadline, responses ? "/responses" : "/chat/completions");
          sse = await res.text();
        } catch (err) {
          // A slow local model can outlast the question's time; that question fails, the run goes on (39.0).
          steps.push({ error: String(err?.message ?? err).split("\n")[0] });
          await route.abort().catch(() => {});
          answered({ error: "timed out" });
          return;
        }
        if (!res.ok()) {
          steps.push({ error: `HTTP ${res.status()}`, body: sse.slice(0, 500) });
          await route.fulfill({ status: res.status(), headers: { "content-type": "application/json" }, body: sse });
          answered({ error: `HTTP ${res.status()}` });
          return;
        }
      }
      const text = textOfSse(sse);
      const finish = finishOfSse(sse);
      steps.push({ step, text: text.slice(0, 20_000), usage: usageOfSse(sse), tools: toolNamesOfSse(sse), finish });
      if (!SCRIPTED) process.stderr.write(`  step ${step}: ${sse.length} bytes, finish ${finish ?? "none"}\n`);
      await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: sse });
      if (finish && finish !== "tool_calls") {
        lastFinish = { text: steps.map((s) => s.text).filter(Boolean).join("\n") };
        scheduleSettle();
      } else if (!finish) {
        answered({ error: `no finish_reason in the reply: ${sse.slice(0, 200)}` });
      }
    } finally {
      inFlight -= 1;
    }
  });

  await p.goto(APP, { waitUntil: "load" });
  await p.waitForTimeout(1000);
  await p.getByRole("button", { name: /open document/i }).first().click();
  await p.waitForTimeout(2500);
  // The reader's margin ask box names itself by aria-label (its placeholder
  // is a suggested question); the chat page's composer by placeholder.
  const asking = /ask about this document|询问这份文档/i;
  const composer = p.getByLabel(asking).or(p.getByPlaceholder(asking)).first();
  await composer.click();
  await composer.fill(q.question);
  await p.keyboard.press("Enter");

  let timer;
  const result = await Promise.race([
    done,
    new Promise((r) => (timer = setTimeout(() => r({ error: "timeout" }), PER_QUESTION_MS))),
  ]);
  clearTimeout(timer);
  if (settleTimer) clearTimeout(settleTimer);
  // Give the chips their checks, and the second reading its say in them.
  await p.waitForTimeout(1500);
  if (sideCalls.size > 0) {
    await Promise.all(sideCalls);
    await p.waitForTimeout(500);
  }
  // A settled margin answer lives on as gutter notes, which carry no chips
  // (37.0). Open the panel via the header toggle (39.0/40.0) to count chips.
  if ((await p.locator("button.cite").count()) === 0 && (await p.locator('.gutter-note[data-gutter-kind="answer"]').count()) > 0) {
    await p.locator(".workspace-header-slot button.header-show-agent").click().catch(() => {});
    await p.waitForTimeout(1500);
  }
  const chips = await p.$$eval("button.cite", (els) => els.map((e) => ({ label: e.textContent, status: e.className.replace(/^cite cite-/, ""), title: e.title })));
  const tally = await p.$eval(".citation-tally", (e) => e.title).catch(() => null);
  // Read the settled assistant transcript persisted after `fixCitations` ran (40.0),
  // rather than concatenating raw SSE steps (which would include pre-fix sentences
  // alongside raw `〔…〕 → …` correction lines).
  const settledAnswer = result.error
    ? null
    : await p
        .evaluate(async () => {
          const invoke = window.__TAURI_INTERNALS__?.invoke;
          if (typeof invoke !== "function") return null;
          const names = await invoke("store_list_cmd", { dir: "chats" }).catch(() => []);
          for (const name of [...(Array.isArray(names) ? names : [])].reverse()) {
            const raw = await invoke("store_read_cmd", { name: `chats/${name}` }).catch(() => null);
            if (typeof raw !== "string") continue;
            try {
              const msgs = JSON.parse(raw);
              if (!Array.isArray(msgs)) continue;
              const last = [...msgs].reverse().find((m) => m?.role === "assistant" && Array.isArray(m.parts));
              if (!last) continue;
              const text = last.parts
                .filter((part) => part?.type === "text" && typeof part.text === "string")
                .map((part) => part.text.trim())
                .filter(Boolean)
                .join("\n");
              if (text) return text;
            } catch {
              // Ignore unparseable sidecar.
            }
          }
          return null;
        })
        .catch(() => null);
  await context.close();
  // What the scorer needs travels with the answer (24.0): a recording stays
  // scoreable against the wordings and facts it was asked with, even after
  // questions.ts moves on.
  return {
    id: q.id,
    kind: q.kind,
    run,
    doc: q.doc,
    question: q.question,
    answerWording: answerWordings(q)[0] ?? null,
    answerWordings: answerWordings(q),
    facts: q.facts ?? [],
    model: MODEL,
    answer: settledAnswer ?? result.text ?? "",
    error: result.error ?? null,
    steps: steps.length,
    citationFixesApplied,
    toolCalls: steps.map((s) => s.tools ?? []),
    usage: steps.map((s) => s.usage).filter(Boolean),
    chips,
    tally,
  };
}

// CHROMIUM names a browser; the project's container has one at
// /opt/pw-browsers/chromium; elsewhere (a CI runner after `npx playwright
// install chromium`) Playwright's own default is the right one (24.0).
const CONTAINER_CHROMIUM = "/opt/pw-browsers/chromium";
const executablePath =
  process.env.CHROMIUM || process.env.PLAYWRIGHT_CHROMIUM_PATH || (existsSync(CONTAINER_CHROMIUM) ? CONTAINER_CHROMIUM : undefined);
const browser = await chromium.launch({ executablePath });
const lines = [];
const total = questions.length * REPEAT;
let asked = 0;
let okCount = 0;
for (let run = 1; run <= REPEAT; run += 1) {
  for (const q of questions) {
    asked += 1;
    process.stderr.write(`[${asked}/${total}] ${q.id}${REPEAT > 1 ? ` (run ${run})` : ""}: ${q.question}\n`);
    const rec = await ask(browser, q, run);
    if (!rec) {
      process.stderr.write(`  skipped — ${q.doc}.pdf not present (run npm run eval:fetch)\n`);
      continue;
    }
    if (!rec.error) okCount += 1;
    lines.push(JSON.stringify(rec));
    process.stderr.write(
      `  ${rec.error ?? `${rec.chips.length} citations: ${rec.chips.map((c) => c.status).join(", ") || "none"}`}` +
        ` · tools ${rec.toolCalls.map((t) => t.join("+") || "-").join(" / ")}\n`,
    );
    writeFileSync(outFile, lines.join("\n") + "\n");
  }
}
await browser.close();
console.log(`recorded ${lines.length} answers to ${outFile}`);
if (OLLAMA) {
  // What the loaded model actually runs with, against what the app asked for.
  try {
    const ps = await (await fetch(`${BASE.replace(/\/v1$/, "")}/api/ps`)).json();
    for (const m of ps.models ?? []) console.log(`ollama: ${m.name} runs with context_length ${m.context_length ?? "?"}; the app sent num_ctx ${sentNumCtx ?? "none"}`);
  } catch (err) {
    console.log(`ollama: /api/ps unreadable (${err})`);
  }
}
if (lines.length > 0 && okCount === 0) {
  console.error("every question failed — exiting non-zero");
  process.exit(1);
}
