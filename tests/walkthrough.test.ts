import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ScriptContext } from "@/lib/rounds/kind";
import type { RoundConfig, Turn, TurnInput } from "@/lib/rounds/types";
import { describeWalkthrough, initialWalkthroughArtifact, walkthroughKind } from "@/lib/walkthrough";
import { analyzeFiles, functionLengths, LONG_FUNCTION, type Probe } from "@/lib/walkthrough/analysis";
import { describeCode, MAX_FILES, MAX_TOTAL_BYTES, walkthroughArtifactSchema, type WalkthroughArtifact } from "@/lib/walkthrough/artifact";
import { gradeWalkthrough, walkthroughGraderBrief } from "@/lib/walkthrough/grade";
import { buildProbes, groupsHit } from "@/lib/walkthrough/probes";
import { lineOf, SAMPLES } from "@/lib/walkthrough/samples";
import { CLOSING, OVERVIEW_FOLLOW_UP, OVERVIEW_PROMPT, walkthroughScripted, WRAP_PROMPT, type WalkScriptState } from "@/lib/walkthrough/scripted";

const config: RoundConfig = { minutes: 30, persona: "neutral", company: null, level: "mid" };

const JS = `import express from "express";
const app = express();
let requestCount = 0;
const API_KEY = "sk-live-abcdef1234567890abcd";

// TODO: add auth before launch
app.get("/users", async (req, res) => {
  requestCount++;
  const rows = await db.query(\`SELECT * FROM users WHERE name = '\${req.query.name}'\`);
  for (const row of rows) {
    for (const other of rows) {
      if (row.id !== other.id && row.email === other.email) row.dupe = true;
    }
  }
  setTimeout(() => cleanup(rows), 86400);
  res.json(eval("(" + req.query.filter + ")"));
});
`;

const longPy = Array.from({ length: LONG_FUNCTION + 5 }, (_, i) => `    total += row[${i % 3}]`).join("\n");
const PY = `import sqlite3
import threading

cache = {}

def load(path):
    f = open(path)
    return f.read()

def find(conn, name):
    return conn.execute(f"SELECT * FROM people WHERE name = '{name}'").fetchall()

def pairs(items):
    out = []
    for a in items:
        for b in items:
            if a < b:
                out.append((a, b))
    return out

def crunch(rows):
    total = 0
${longPy}
    return total

def main():
    name = input("name? ")
    t = threading.Thread(target=load, args=("x",))
    print(find(sqlite3.connect("db"), name))
`;

const kinds = (files: Record<string, string>) => analyzeFiles(files, 50).map((f) => f.kind);

describe("static analysis", () => {
  it("finds the risky spots in JavaScript", () => {
    const found = analyzeFiles({ "src/server.js": JS }, 50);
    const k = found.map((f) => f.kind);
    for (const kind of ["secret", "sql", "eval", "input-validation", "global-state", "nested-loops", "todo", "magic-number", "error-handling", "no-tests"]) expect(k).toContain(kind);
    const sql = found.find((f) => f.kind === "sql")!;
    expect(sql.file).toBe("src/server.js");
    expect(sql.line).toBe(9);
    expect(sql.snippet).toContain("SELECT");
    expect(found.find((f) => f.kind === "nested-loops")!.line).toBe(11);
    expect(found.find((f) => f.kind === "global-state")!.question).toContain("requestCount");
    expect(found.find((f) => f.kind === "magic-number")!.question).toContain("86400");
    // Most specific (security) first.
    expect(found[0].kind).toBe("secret");
  });

  it("finds the risky spots in Python", () => {
    const found = analyzeFiles({ "app/main.py": PY }, 50);
    const k = found.map((f) => f.kind);
    for (const kind of ["sql", "input-validation", "concurrency", "error-handling", "global-state", "nested-loops", "long-function", "no-tests"]) expect(k).toContain(kind);
    expect(found.find((f) => f.kind === "nested-loops")!.line).toBe(16);
    expect(found.find((f) => f.kind === "long-function")!.question).toContain("crunch");
    expect(found.find((f) => f.kind === "global-state")!.question).toContain("cache");
  });

  it("stays quiet about clean, tested code and ignores comments and strings", () => {
    const files = {
      "src/sum.ts": `export const MAX_ITEMS = 500;\n// eval( is mentioned in a comment\nexport function sum(xs: number[]): number {\n  const msg = "for (;;) { select * from t }";\n  let total = 0;\n  for (const x of xs.slice(0, MAX_ITEMS)) total += x;\n  return total;\n}\n`,
      "src/sum.test.ts": `import { sum } from "./sum";\ntest("adds", () => expect(sum([1, 2, 3])).toBe(6));\n`,
    };
    expect(kinds(files)).toEqual([]);
    const probes = buildProbes("own", { files });
    expect(probes.map((p) => p.kind)).toEqual(["structure", "tradeoffs", "testing", "scale", "deploy", "more-time"]);
  });

  it("measures function length in both languages", () => {
    const js = `function short() {\n  return 1;\n}\n\nconst arrow = async (a, b) => {\n  const c = a + b;\n  if (c) {\n    return c;\n  }\n  return 0;\n};\n`;
    expect(functionLengths("a.js", js)).toEqual([
      { name: "short", line: 1, length: 3 },
      { name: "arrow", line: 5, length: 7 },
    ]);
    const crunch = functionLengths("m.py", PY).find((f) => f.name === "crunch")!;
    expect(crunch.length).toBeGreaterThan(LONG_FUNCTION);
    expect(functionLengths("m.py", PY).find((f) => f.name === "load")!.length).toBe(3);
  });

  it("matches keyword groups on whole words, both sides normalized", () => {
    expect(groupsHit("It's O(n^2) so I'd use a hash map", [["o(n"], ["hash map"], ["heap"]])).toEqual([0, 1]);
    expect(groupsHit("we persisted it", [["persist"]])).toEqual([0]);
    expect(groupsHit("testing", [["test"]])).toEqual([]);
  });
});

describe("walkthrough artifact", () => {
  const base: WalkthroughArtifact = { title: "Thing", description: "d", context: "c", files: { "src/a.ts": "x" }, notes: "" };

  it("accepts a normal artifact and rejects bad paths", () => {
    expect(walkthroughArtifactSchema.safeParse(base).success).toBe(true);
    for (const p of ["../etc/passwd", "/abs/path.ts", "a//b.ts", "src/../x.ts", "", "a\\b.ts"]) {
      expect(walkthroughArtifactSchema.safeParse({ ...base, files: { [p]: "x" } }).success, p).toBe(false);
    }
    expect(walkthroughArtifactSchema.safeParse({ ...base, title: " " }).success).toBe(false);
    expect(walkthroughArtifactSchema.safeParse({ ...base, files: {} }).success).toBe(false);
  });

  it("enforces the file and size limits", () => {
    const many = Object.fromEntries(Array.from({ length: MAX_FILES + 1 }, (_, i) => [`f${i}.py`, "pass"]));
    expect(walkthroughArtifactSchema.safeParse({ ...base, files: many }).success).toBe(false);
    const big = { "a.py": "x".repeat(MAX_TOTAL_BYTES / 2), "b.py": "y".repeat(MAX_TOTAL_BYTES / 2 + 1) };
    const r = walkthroughArtifactSchema.safeParse({ ...base, files: big });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toContain("KB");
    expect(walkthroughArtifactSchema.safeParse({ ...base, files: { "a.py": "x".repeat(MAX_TOTAL_BYTES) } }).success).toBe(true);
  });

  it("describes the code with line numbers, trimmed to a budget", () => {
    const text = describeCode({ "b.py": "print(1)\nprint(2)", "README.md": "hi" });
    expect(text.indexOf("--- b.py")).toBeLessThan(text.indexOf("--- README.md"));
    expect(text).toContain("1  print(1)");
    expect(text).toContain("2  print(2)");
    const huge = describeCode({ "a.py": Array.from({ length: 5000 }, (_, i) => `x = ${i}`).join("\n"), "b.py": "y = 1" }, 4000);
    expect(huge.length).toBeLessThan(5000);
    expect(huge).toMatch(/more lines\)/);
    expect(huge).toContain("--- b.py");
    const full = describeWalkthrough("own", { ...base, files: { "src/server.js": JS }, notes: "point at line 9" });
    expect(full).toContain("point at line 9");
    expect(full).toContain("Quick static scan");
    expect(full).toContain("SQL built from strings");
  });
});

describe("sample take-homes", () => {
  it("are complete", () => {
    expect(SAMPLES.length).toBe(3);
    expect(new Set(SAMPLES.map((s) => s.id)).size).toBe(3);
    expect(new Set(SAMPLES.map((s) => s.language)).size).toBeGreaterThanOrEqual(2);
    for (const s of SAMPLES) {
      const lines = Object.values(s.files).reduce((n, f) => n + f.split("\n").length, 0);
      expect(lines, s.id).toBeGreaterThanOrEqual(150);
      expect(lines, s.id).toBeLessThanOrEqual(400);
      expect(Object.keys(s.files).length).toBeGreaterThanOrEqual(4);
      expect(s.files[s.entry], `${s.id} entry`).toBeDefined();
      expect(s.brief.length).toBeGreaterThan(100);
      expect(s.decisions.length).toBeGreaterThanOrEqual(4);
      expect(s.weaknesses.length).toBeGreaterThanOrEqual(4);
      expect(s.strong.length).toBeGreaterThanOrEqual(4);
      for (const w of s.weaknesses) expect(w.keywords.length, w.title).toBeGreaterThan(0);
      for (const p of s.probes) expect(lineOf(s.files[p.file], p.find), `${s.id}: ${p.find}`).toBeDefined();
      expect(walkthroughArtifactSchema.safeParse(initialWalkthroughArtifact(s.id)).success).toBe(true);
      // The static scan finds something to ask about in every sample.
      expect(analyzeFiles(s.files).length, s.id).toBeGreaterThan(0);
      expect(walkthroughGraderBrief(s.id)).toContain("Known weaknesses");
      const prompt = walkthroughKind.systemPrompt(s.id, config, null);
      expect(prompt).toContain(s.brief);
      expect(prompt).toContain("<silent>");
    }
  });

  it("plants the weaknesses the scan should catch", () => {
    const k = (id: string) => kinds(SAMPLES.find((s) => s.id === id)!.files);
    expect(k("notes-api")).toEqual(expect.arrayContaining(["secret", "nested-loops", "todo"]));
    expect(k("csv-report")).toEqual(expect.arrayContaining(["sql", "nested-loops"]));
    expect(k("job-queue")).toEqual(expect.arrayContaining(["global-state", "no-tests", "todo"]));
  });

  it("asks the security finding first, then the curated probes", () => {
    const notes = SAMPLES.find((s) => s.id === "notes-api")!;
    const probes = buildProbes(notes.id, { files: notes.files });
    expect(probes[0].kind).toBe("secret");
    expect(probes.slice(1, 6).every((p) => p.kind === "sample")).toBe(true);
    // A finding next to a curated probe isn't asked twice.
    expect(probes.filter((p) => p.file === "src/store.js" && p.kind === "nested-loops")).toEqual([]);
  });
});

/** Drives the scripted interviewer through a whole round with canned answers. */
function simulate(topicId: string, artifact: WalkthroughArtifact, answer: (said: string, probe: Probe | undefined, n: number) => string, opts: { minutes?: number; stepMs?: number } = {}) {
  const minutes = opts.minutes ?? 30;
  const total = minutes * 60_000;
  const step = opts.stepMs ?? 80_000;
  const probes = buildProbes(topicId, artifact);
  const transcript: Turn[] = [];
  let state: Record<string, unknown> = {};
  let t = 0;
  const turn = (input: TurnInput) => {
    const ctx: ScriptContext<WalkthroughArtifact> = { topicId, config: { ...config, minutes: minutes as 30 }, companyName: null, transcript, artifact, input, elapsedMs: t, remainingMs: total - t, state };
    const r = walkthroughScripted(ctx);
    state = r.state;
    if (r.text !== "<silent>") transcript.push({ speaker: "interviewer", text: r.text, t });
    return r.text;
  };
  let said = turn({ kind: "start" });
  for (let n = 0; n < 40 && !said.includes(CLOSING); n++) {
    t += step;
    const probe = probes.find((p) => said.includes(p.question));
    const text = answer(said, probe, n);
    transcript.push({ speaker: "candidate", text, t, source: "typed" });
    said = turn({ kind: "say", text, source: "typed" });
  }
  return { transcript, state: state as unknown as WalkScriptState, probes, durationMs: t };
}

const STRONG_OVERVIEW =
  "It's an in-process job queue. The entry point is index.ts, which registers handlers and starts the queue. The main class is JobQueue in queue.ts: it keeps jobs in a map, a timer polls for due jobs, and each job runs through its handler. Backoff lives in its own file because it's a pure function, so the flow is enqueue, tick, run, then retry or mark dead.";

function strongAnswer(said: string, probe: Probe | undefined): string {
  if (said.includes(OVERVIEW_PROMPT) || said.includes(OVERVIEW_FOLLOW_UP)) return STRONG_OVERVIEW;
  if (said.includes(WRAP_PROMPT))
    return "If I had more time I would add persistence first, because losing jobs on a restart is the biggest weakness, then a handler timeout. What does your team use for background jobs?";
  const words = (probe?.keywords ?? [["design"]]).map((g) => g[0]).join(", ");
  return `I chose this because of ${words}. The trade-off is simplicity instead of durability, rather than adding Redis. Honestly it's a weakness: it doesn't handle a crash, and I should have added a timeout. I'd test it with unit tests and fake timers, mock the handlers, and cover edge cases like a handler that throws, with integration tests in CI. The complexity is linear in the number of jobs, and an idempotency key would stop duplicates.`;
}

describe("scripted walkthrough interviewer", () => {
  const sample = SAMPLES.find((s) => s.id === "job-queue")!;
  const artifact = initialWalkthroughArtifact(sample.id);
  const ctx = (input: TurnInput, state: Record<string, unknown>, transcript: Turn[], elapsedMs = 60_000): ScriptContext<WalkthroughArtifact> => ({
    topicId: sample.id,
    config,
    companyName: null,
    transcript,
    artifact,
    input,
    elapsedMs,
    remainingMs: 30 * 60_000 - elapsedMs,
    state,
  });

  it("asks for an overview, follows up once on a thin one, then probes the code", () => {
    const open = walkthroughScripted(ctx({ kind: "start" }, {}, []));
    expect(open.text).toContain(OVERVIEW_PROMPT);
    expect(open.text).toContain("job queue");
    const thin = walkthroughScripted(ctx({ kind: "say", text: "It's a job queue.", source: "typed" }, open.state, []));
    expect(thin.text).toBe(OVERVIEW_FOLLOW_UP);
    const again = walkthroughScripted(ctx({ kind: "say", text: "It runs jobs.", source: "typed" }, thin.state, []));
    // Only one overview follow-up; then the most specific probe, pointing at file and line.
    expect(again.text).toContain("In backoff.ts, line 9");
    expect(again.text).toContain("full jitter");
    const s = again.state as unknown as WalkScriptState;
    expect(s.phase).toBe("probes");
    expect(s.asked).toEqual(["sample:0"]);

    const vague = walkthroughScripted(ctx({ kind: "say", text: "It uses random numbers for the delay so retries are spread out over time a lot.", source: "typed" }, again.state, []));
    expect((vague.state as unknown as WalkScriptState).followUps).toEqual(["overview", "sample:0"]);
    expect(vague.text).toMatch(/reasoning|alternative|trade-off/);
    const after = walkthroughScripted(ctx({ kind: "say", text: "Same.", source: "typed" }, vague.state, []));
    // One follow-up per probe; then on to the next.
    expect(after.text).toContain("queue.ts, line 52");

    const clarify = walkthroughScripted(ctx({ kind: "say", text: "Sorry, what do you mean?", source: "typed" }, after.state, []));
    expect(clarify.text).toContain("Sure.");
    expect(clarify.text).toContain("poll on a timer");
  });

  it("wraps up on the clock, takes a question, and closes", () => {
    const open = walkthroughScripted(ctx({ kind: "start" }, {}, []));
    const late = walkthroughScripted(ctx({ kind: "say", text: STRONG_OVERVIEW, source: "typed" }, open.state, [], 27 * 60_000));
    expect(late.text).toContain(WRAP_PROMPT);
    expect(walkthroughScripted(ctx({ kind: "wrap" }, late.state, [])).text).toBe("<silent>");
    expect(walkthroughScripted(ctx({ kind: "silence" }, late.state, [])).text).toBe("<silent>");
    const close = walkthroughScripted(ctx({ kind: "say", text: "I'd add tests. How big is the team?", source: "typed" }, late.state, []));
    expect(close.text).toContain("Good question");
    expect(close.text).toContain(CLOSING);
    expect(walkthroughScripted(ctx({ kind: "say", text: "one more thing", source: "typed" }, close.state, [])).text).toContain("out of time");
    expect(walkthroughScripted(ctx({ kind: "silence" }, close.state, [])).text).toBe("<silent>");

    const early = walkthroughScripted(ctx({ kind: "wrap" }, open.state, []));
    expect(early.text).toContain(WRAP_PROMPT);
  });

  it("nudges on silence and names the own project at the start", () => {
    const own: WalkthroughArtifact = { title: "Ledger service", description: "", context: "", files: { "main.py": PY }, notes: "" };
    const open = walkthroughScripted({ ...ctx({ kind: "start" }, {}, []), topicId: "own", artifact: own });
    expect(open.text).toContain("Ledger service");
    const probes = (open.state as unknown as WalkScriptState).probes;
    expect(probes[0].kind).toBe("sql");
    expect(walkthroughScripted(ctx({ kind: "silence" }, open.state, [])).text).toContain("entry point");
  });

  it("runs a whole round through every probe it has time for", () => {
    const { transcript, state } = simulate(sample.id, artifact, (said, probe) => strongAnswer(said, probe));
    expect(transcript.at(-1)!.text).toContain(CLOSING);
    expect(state.phase).toBe("closed");
    expect(state.asked.length).toBeGreaterThanOrEqual(8);
    expect(state.followUps).toEqual([]);
    expect(transcript.filter((t) => t.text.includes(WRAP_PROMPT))).toHaveLength(1);
  });
});

describe("walkthrough grading", () => {
  const sample = SAMPLES.find((s) => s.id === "job-queue")!;
  const artifact = initialWalkthroughArtifact(sample.id);

  it("grades a strong walkthrough above a weak one", () => {
    const strong = simulate(sample.id, artifact, (said, probe) => strongAnswer(said, probe));
    const weak = simulate(sample.id, artifact, () => "It just works that way.");
    const g = (r: typeof strong) => gradeWalkthrough({ topicId: sample.id, config, companyName: null, transcript: r.transcript, artifact, durationMs: r.durationMs });
    const hi = g(strong);
    const lo = g(weak);
    expect(hi.overall).toBeGreaterThan(3);
    expect(lo.overall).toBeLessThan(2);
    expect(["hire", "strong-hire"]).toContain(hi.hire.signal);
    expect(["no", "strong-no"]).toContain(lo.hire.signal);
    for (const k of walkthroughKind.rubric) expect(hi.rubric[k].score, k).toBeGreaterThanOrEqual(lo.rubric[k].score);

    const check = (r: typeof hi, label: string) => r.checks.find((c) => c.label === label)!.ok;
    for (const label of ["Gave an overview first", "Explained trade-offs", "Acknowledged weaknesses", "Discussed testing", "Addressed most probes", "Said what you'd improve", "Asked the interviewer a question"]) {
      expect(check(hi, label), label).toBe(true);
      expect(check(lo, label), label).toBe(false);
    }

    const probes = hi.extra!.probes as { id: string; addressed: boolean; followedUp: boolean }[];
    expect(probes.length).toBeGreaterThanOrEqual(8);
    expect(probes[0].id).toBe("sample:0");
    expect(probes.every((p) => p.addressed && !p.followedUp)).toBe(true);
    const weakProbes = lo.extra!.probes as { addressed: boolean; followedUp: boolean }[];
    expect(weakProbes.every((p) => !p.addressed && p.followedUp)).toBe(true);
    expect((hi.extra!.raised as string[]).length).toBeGreaterThanOrEqual(2);
    expect(lo.focus.length).toBeGreaterThan(0);
    expect(hi.moments.some((m) => m.text.startsWith("Probe:"))).toBe(true);
  });

  it("handles an empty round and Claude-worded questions", () => {
    const empty = gradeWalkthrough({ topicId: sample.id, config, companyName: null, transcript: [], artifact, durationMs: 0 });
    expect(empty.overall).toBe(1);
    expect(empty.summary).toContain("before you said anything");

    const claudeish: Turn[] = [
      { speaker: "interviewer", text: "Hi, walk me through it at a high level.", t: 0 },
      { speaker: "candidate", text: STRONG_OVERVIEW, t: 10_000 },
      { speaker: "interviewer", text: "Why did you poll instead of waking on enqueue?", t: 60_000 },
      { speaker: "candidate", text: "Because one code path handles delayed and retried jobs; the trade-off is latency and idle CPU instead of complexity.", t: 90_000 },
    ];
    const r = gradeWalkthrough({ topicId: sample.id, config, companyName: null, transcript: claudeish, artifact, durationMs: 120_000 });
    const probes = r.extra!.probes as { title: string; addressed: boolean }[];
    expect(probes).toHaveLength(1);
    expect(probes[0].title).toBe("Interviewer question");
    expect(r.checks.find((c) => c.label === "Gave an overview first")!.ok).toBe(true);
  });

  it("briefs the grader on own code with how to judge it", () => {
    expect(walkthroughGraderBrief("own")).toContain("brought their own code");
  });
});

// The shared round engine with walkthrough rounds, against an embedded database.
describe("walkthrough rounds in the engine", () => {
  beforeAll(() => {
    process.env.PGLITE_DIR = mkdtempSync(path.join(tmpdir(), "walk-db-"));
    delete process.env.ANTHROPIC_API_KEY;
  });

  const drain = async (g: AsyncGenerator<string>) => {
    let out = "";
    for await (const c of g) out += c;
    return out;
  };

  async function setup() {
    const { db, schema, ensureMigrated } = await import("@/lib/db");
    const rounds = await import("@/lib/rounds");
    await ensureMigrated();
    const userId = `u-${Math.random().toString(36).slice(2)}`;
    await db.insert(schema.user).values({ id: userId, name: "T", email: `${userId}@x.dev` });
    return { rounds, userId };
  }

  it("runs a sample round from Start to report", { timeout: 240_000 }, async () => {
    const { rounds, userId } = await setup();
    const id = await rounds.createRound(userId, "walkthrough", "csv-report", config);
    let round = (await rounds.getRound(id, userId))!;
    expect((round.artifact as WalkthroughArtifact).files["report/cli.py"]).toContain("argparse");
    expect(await drain(rounds.runRoundTurn(round, { kind: "start" }))).toContain(OVERVIEW_PROMPT);
    round = (await rounds.getRound(id, userId))!;
    const reply = await drain(rounds.runRoundTurn(round, { kind: "say", text: "It parses a CSV and prints a report.", source: "typed" }));
    expect(reply).toBe(OVERVIEW_FOLLOW_UP);

    const edited = { ...(round.artifact as WalkthroughArtifact), notes: "parse -> aggregate -> render" };
    await rounds.saveArtifact(round, edited);
    await expect(rounds.saveArtifact(round, { ...edited, files: { "../x.py": "" } })).rejects.toThrow();
    const probe = await drain(
      rounds.runRoundTurn(round, {
        kind: "say",
        text: "cli.py is the entry point; it parses arguments, calls read_sales in parse.py, then summarize in aggregate.py, then a renderer. Each stage is a pure function, so the modules are easy to test on their own, and export.py is optional.",
        source: "voice",
      }),
    );
    expect(probe).toContain("parse.py, line 54");

    await rounds.finishRound(round);
    round = (await rounds.getRound(id, userId))!;
    expect((round.artifact as WalkthroughArtifact).notes).toBe("parse -> aggregate -> render");
    const report = await rounds.generateRoundReport(round);
    expect(report.generator).toBe("heuristic");
    expect(Object.keys(report.rubric)).toEqual([...walkthroughKind.rubric]);
    expect((report.extra!.probes as unknown[]).length).toBe(1);
    expect(report.checks.find((c) => c.label === "Gave an overview first")!.ok).toBe(true);
  });

  it("creates a bring-your-own round from pasted code and rejects bad artifacts", { timeout: 240_000 }, async () => {
    const { rounds, userId } = await setup();
    const own: WalkthroughArtifact = { title: "Ledger", description: "Double-entry ledger", context: "Side project", files: { "ledger/main.py": PY }, notes: "" };
    const id = await rounds.createRound(userId, "walkthrough", "own", { ...config, minutes: 20 }, own);
    const round = (await rounds.getRound(id, userId))!;
    expect((round.artifact as WalkthroughArtifact).title).toBe("Ledger");
    const open = await drain(rounds.runRoundTurn(round, { kind: "start" }));
    expect(open).toContain("Ledger");
    await expect(rounds.createRound(userId, "walkthrough", "own", config, { ...own, files: {} })).rejects.toThrow();
    await expect(rounds.createRound(userId, "walkthrough", "nope", config, own)).rejects.toThrow("Unknown round topic");
    expect((await rounds.listRounds(userId, "walkthrough")).map((r) => r.id)).toEqual([id]);
  });
});
