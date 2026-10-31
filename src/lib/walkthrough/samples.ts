// Built-in take-homes for walkthrough rounds, written for this app: each has a
// brief, its code (sample-files.ts), and reference notes for the interviewer
// and grader: the decisions worth defending, the known weaknesses, and what a
// strong walkthrough mentions.
import { CSV_REPORT_FILES, JOB_QUEUE_FILES, NOTES_API_FILES } from "./sample-files";

export interface SampleProbe {
  file: string;
  /** Text on the line the question points at; the line number is looked up from it. */
  find: string;
  question: string;
  keywords: string[][];
}

export interface Sample {
  id: string;
  title: string;
  language: "TypeScript" | "JavaScript" | "Python";
  summary: string;
  /** The take-home prompt the candidate was given. */
  brief: string;
  /** What the code does, as the candidate might describe it. */
  description: string;
  files: Record<string, string>;
  /** The file the room opens first. */
  entry: string;
  decisions: { title: string; why: string }[];
  weaknesses: { title: string; detail: string; keywords: string[][] }[];
  /** What a strong walkthrough mentions. */
  strong: string[];
  /** Curated questions about the decisions, asked before the generic ones. */
  probes: SampleProbe[];
}

export const SAMPLES: Sample[] = [
  {
    id: "job-queue",
    title: "In-process job queue with retries",
    language: "TypeScript",
    summary: "A background job queue for a Node service: concurrency limit, exponential backoff with jitter, dead jobs.",
    brief:
      "Build an in-process background job queue for a Node service. Callers enqueue a job with a type and a payload; jobs run with a concurrency limit, failures are retried with backoff, and callers can check a job's status. No external services (no Redis, no database). Aim for about three hours.",
    description: "A JobQueue class keeps jobs in a Map, a timer starts due jobs up to the concurrency limit, and failures retry with exponential backoff and full jitter until they're marked dead.",
    files: JOB_QUEUE_FILES,
    entry: "src/queue.ts",
    decisions: [
      { title: "Jobs in an in-memory Map", why: "The brief ruled out external services; a Map is simple and fast, at the cost of losing jobs on restart." },
      { title: "Polling every 250 ms instead of waking on enqueue", why: "One code path for new, delayed and retried jobs, with bounded latency; it wastes ticks when idle and adds up to pollMs of delay." },
      { title: "Exponential backoff with full jitter, capped at 60 s", why: "Spreads retries out so many failing jobs don't hammer a recovering dependency in lockstep." },
      { title: "At-least-once delivery", why: "A job that fails partway runs again, so handlers must be idempotent; exactly-once isn't achievable without coordination with the side effect." },
      { title: "A module-level handler registry", why: "Register handlers once at startup and share them across queues; it makes tests and multiple configurations harder." },
    ],
    weaknesses: [
      { title: "Jobs are lost on a crash or restart", detail: "Everything queued or running lives in process memory. Persist to a store (or accept loss and say so).", keywords: [["persist", "persistence", "durable", "database", "redis", "disk", "store"], ["restart", "crash", "crashes", "lost", "lose", "deploy"]] },
      { title: "No handler timeout", detail: "A handler that never settles holds a concurrency slot forever; add a timeout with an AbortSignal.", keywords: [["timeout", "timeouts", "hang", "hangs", "hung", "never returns", "stuck"], ["abort", "abortcontroller", "abortsignal", "cancel", "slot"]] },
      { title: "Every tick scans every job", detail: "tick() walks the whole Map each poll, O(n) even when nothing is due; a min-heap keyed by runAt fixes it.", keywords: [["heap", "priority queue", "sorted", "min heap"], ["o(n)", "linear", "scan", "scans", "every job", "whole map"]] },
      { title: "No tests", detail: "Backoff, retries, dead-lettering and the concurrency limit are all untested; a fake clock makes them easy to test.", keywords: [["test", "tests", "unit test", "testing"], ["fake timers", "fake clock", "inject", "random"]] },
      { title: "Handlers must be idempotent but nothing enforces it", detail: "At-least-once delivery means duplicate emails or invoices; an idempotency key per job helps.", keywords: [["idempotent", "idempotency", "duplicate", "duplicates", "twice", "exactly once", "at least once"]] },
    ],
    strong: [
      "Opens with the shape: JobQueue owns the Map and the timer; handlers are registered separately; backoff is a pure function.",
      "Explains at-least-once delivery and why handlers must be idempotent, with the welcome email as the example.",
      "Defends full jitter against fixed or plain exponential delays (thundering herd).",
      "Owns the restart problem and says what persistence would look like (a table with status and run_at, or Redis sorted sets).",
      "Spots the missing handler timeout and the O(n) scan, and proposes a heap or a sorted structure.",
      "Describes tests with a fake clock and an injected random function, which backoffDelay already allows.",
    ],
    probes: [
      { file: "src/backoff.ts", find: "random() * ceiling", question: "Why full jitter on the backoff, rather than a plain exponential delay?", keywords: [["jitter", "random", "randomness"], ["thundering herd", "lockstep", "same time", "spread", "synchronized", "synchronised"], ["cap", "maximum", "ceiling"]] },
      { file: "src/queue.ts", find: "setInterval(() => this.tick()", question: "Why poll on a timer instead of starting work as soon as a job is enqueued?", keywords: [["poll", "polling", "timer", "interval"], ["simple", "simpler", "one code path", "delayed", "retries"], ["latency", "idle", "wasted", "cpu", "event", "wake"]] },
      { file: "src/queue.ts", find: "private jobs = new Map", question: "What happens to queued and running jobs if the process restarts?", keywords: [["lost", "lose", "gone", "restart", "crash"], ["persist", "persistence", "database", "redis", "disk", "durable"], ["brief", "trade-off", "tradeoff", "acceptable", "requirement"]] },
      { file: "src/queue.ts", find: "await handler(job.payload, job)", question: "What happens if a handler never returns?", keywords: [["timeout", "hang", "hangs", "stuck", "forever"], ["slot", "concurrency", "running", "blocks"], ["abort", "cancel", "abortcontroller", "promise.race"]] },
      { file: "src/queue.ts", find: "job.attempts++", question: "Can the same job run twice? What does that mean for a handler like the welcome email?", keywords: [["twice", "duplicate", "again", "at least once", "exactly once"], ["idempotent", "idempotency", "key", "dedupe", "deduplicate"]] },
    ],
  },
  {
    id: "notes-api",
    title: "Notes REST API with an in-memory store",
    language: "JavaScript",
    summary: "CRUD, tag filtering and pagination on Node's http module with no dependencies, plus a few tests.",
    brief:
      "Build a small REST API for notes: create, read, update and delete, and list notes with pagination and a tag filter. Keep data in memory; no database is needed. Include some tests. Use Node with minimal dependencies. Aim for about three hours.",
    description: "server.js does routing, JSON parsing and errors; routes.js has one handler per endpoint; store.js keeps notes in a Map behind a small interface; validate.js checks new notes.",
    files: NOTES_API_FILES,
    entry: "server.js",
    decisions: [
      { title: "No framework, just node:http", why: "The brief asked for minimal dependencies; a 20-line router is enough for five routes, at the cost of hand-rolled parsing and errors." },
      { title: "Storage behind store.js", why: "Routes never touch the Map, so a database could replace it in one module." },
      { title: "One error shape", why: "Every error is { error } with a status, and unexpected errors are logged and returned as a generic 500." },
      { title: "Offset pagination, newest first", why: "Simple to build and to call; it can skip or repeat items as notes are added between pages." },
      { title: "Validation as a function returning problems", why: "Collects every problem at once for a useful 400, and is easy to unit test." },
    ],
    weaknesses: [
      { title: "PATCH doesn't validate and assigns the whole body", detail: "updateNote passes the body straight to Object.assign, so a client can overwrite id or createdAt, or set a title to a number.", keywords: [["patch", "update", "updatenote", "object.assign"], ["validate", "validation", "mass assignment", "overwrite", "id", "createdat", "allowlist", "whitelist"]] },
      { title: "A hard-coded admin token", detail: "ADMIN_TOKEN is in the source; it belongs in configuration, and real auth would check a user, not a shared token.", keywords: [["token", "admin", "secret", "hard coded", "hard-coded", "hardcoded"], ["environment", "env", "config", "auth", "authentication", "authorization"]] },
      { title: "Listing scans every note", detail: "list() checks every note and every tag on each request; an index from tag to note ids fixes the filter, and sorting happens on every call.", keywords: [["scan", "linear", "o(n", "every note", "nested"], ["index", "inverted index", "map", "set", "database"]] },
      { title: "Unbounded request bodies", detail: "readJson buffers any size of body (the TODO says so); cap it and return 413.", keywords: [["body size", "size limit", "limit", "cap", "large", "huge", "413"], ["memory", "dos", "denial", "abuse"]] },
      { title: "State lives in the process", detail: "The Map and the id counter are module-level: one instance only, data gone on restart, and tests share state (hence clear()).", keywords: [["global", "module level", "in memory", "restart", "lost"], ["instance", "instances", "horizontal", "database", "persistence"]] },
      { title: "No route-level tests", detail: "Tests cover the store and validation but not HTTP status codes, errors or the router.", keywords: [["integration", "route", "routes", "http", "endpoint", "supertest", "status code"]] },
    ],
    strong: [
      "Walks one request through server.js (match, readJson, handler, send) and explains why there's no framework.",
      "Explains the store boundary and what changes when a database replaces the Map (ids, sorting and filtering move into queries).",
      "Owns the PATCH gap: no validation and mass assignment through Object.assign; proposes an allowlist and reusing validateNote.",
      "Moves the admin token to configuration and says what real authentication would look like.",
      "Knows offset pagination's failure mode and when cursor pagination is worth it.",
      "Says what route-level tests they'd add, such as a 404, a bad JSON body and a forbidden delete.",
    ],
    probes: [
      { file: "src/routes.js", find: "store.update(params.id, body)", question: "What can a client send to PATCH, and what stops them from changing fields they shouldn't?", keywords: [["validate", "validation", "validatenote", "check"], ["allowlist", "whitelist", "pick", "only", "fields", "mass assignment"], ["id", "createdat", "overwrite"]] },
      { file: "src/store.js", find: "const notes = new Map()", question: "Why put storage behind its own module, and what would change if a database replaced the Map?", keywords: [["interface", "boundary", "swap", "replace", "abstraction", "module"], ["database", "sql", "postgres", "query", "queries", "index"], ["async", "await", "transaction", "id", "ids"]] },
      { file: "src/store.js", find: "const start = (page - 1) * limit", question: "Why offset pagination? What goes wrong when notes are added while someone is paging?", keywords: [["offset", "skip", "duplicate", "duplicates", "missed", "repeat", "shift"], ["cursor", "keyset", "seek", "after", "token"]] },
      { file: "src/store.js", find: "for (const tag of tags)", question: "How does listing behave as the number of notes grows? What does each request cost?", keywords: [["scan", "every note", "linear", "o(n", "nested", "loop"], ["index", "inverted index", "map", "set", "database", "tag to"], ["sort", "sorting", "pagination", "cache"]] },
      { file: "server.js", find: "const table = [", question: "Why write your own router instead of using a framework like Express?", keywords: [["dependencies", "dependency", "minimal", "brief"], ["simple", "small", "five routes", "enough"], ["middleware", "maintain", "maintenance", "grow", "framework", "express"]] },
    ],
  },
  {
    id: "csv-report",
    title: "Sales CSV report CLI",
    language: "Python",
    summary: "A command-line tool that parses a messy sales CSV and prints totals and top products by region or month.",
    brief:
      "Write a command-line tool that reads a CSV of sales (date, region, product, quantity, unit_price) and prints a summary grouped by region or by month: revenue, units, orders and the top three products per group. Handle messy input sensibly. Python 3, standard library only. Aim for two to three hours.",
    description: "cli.py parses arguments and wires it together; parse.py turns rows into Sale records and counts the ones it skips; aggregate.py groups and ranks; render.py prints Markdown or CSV; export.py optionally writes rows to SQLite.",
    files: CSV_REPORT_FILES,
    entry: "report/cli.py",
    decisions: [
      { title: "Skip and count bad rows instead of failing", why: "Real exports are messy; one bad row shouldn't stop a report, but the count tells you something was dropped." },
      { title: "A pipeline of small modules", why: "parse, aggregate and render are separate and pure, so each is easy to test; cli.py only wires them together." },
      { title: "Frozen Sale dataclass", why: "Immutable records with a computed total; clear types without a dependency." },
      { title: "Exit codes and stderr for problems", why: "Errors and the skipped count go to stderr so stdout stays clean for piping CSV." },
      { title: "Standard library only", why: "The brief required it; csv and argparse cover it." },
    ],
    weaknesses: [
      { title: "Money in floats", detail: "unit_price is a float, so totals can drift by cents; Decimal (or integer cents) is the fix.", keywords: [["float", "floats", "floating point", "rounding", "precision", "cents"], ["decimal", "integer cents", "cents"]] },
      { title: "SQL export builds statements with f-strings", detail: "Both the table name and the values are pasted into SQL: injection and quoting bugs (a product named O'Brien breaks it). Use ? placeholders and validate the table name.", keywords: [["injection", "f-string", "f string", "quote", "quoting", "escape"], ["placeholder", "placeholders", "parameterized", "parameterised", "executemany"]] },
      { title: "The whole file is loaded into memory", detail: "read_sales builds a list of every row, then every Sale; streaming and aggregating as rows arrive would handle files of any size.", keywords: [["memory", "load", "loads", "whole file", "list"], ["stream", "streaming", "generator", "iterate", "chunk", "chunks", "incremental"]] },
      { title: "Skipped rows aren't explained", detail: "Only a count is reported; line numbers and reasons would make bad input fixable.", keywords: [["skipped", "skip", "bad rows", "silently"], ["line number", "line numbers", "reason", "reasons", "log", "report", "warning"]] },
      { title: "Top products uses a linear search per sale", detail: "The products list is searched for every sale, O(n * products) per group; a dict or Counter makes it linear.", keywords: [["dict", "dictionary", "counter", "hash", "defaultdict"], ["o(n", "quadratic", "linear search", "nested loop", "complexity"]] },
      { title: "One date format only", detail: "Dates must be YYYY-MM-DD; anything else is silently skipped.", keywords: [["date", "dates", "format", "formats", "strptime"], ["locale", "timezone", "dateutil", "configurable"]] },
    ],
    strong: [
      "Describes the pipeline (parse, aggregate, render) and why each stage is a pure function that is easy to test.",
      "Defends skipping bad rows, then admits it should report which rows and why.",
      "Spots floats for money and proposes Decimal or integer cents.",
      "Owns the f-string SQL in export.py and rewrites it with placeholders and a validated table name.",
      "Explains the memory profile and how to stream large files, aggregating as rows are read.",
      "Replaces the nested product search with a dict or Counter and states the complexity before and after.",
    ],
    probes: [
      { file: "report/parse.py", find: "skipped += 1", question: "Why skip bad rows rather than stop with an error? How would someone find out what was skipped?", keywords: [["messy", "real data", "robust", "one bad row", "keep going"], ["count", "line number", "line numbers", "reason", "log", "report"], ["strict", "flag", "option", "fail"]] },
      { file: "report/parse.py", find: "unit_price: float", question: "Why a float for the price? What happens to totals with lots of rows?", keywords: [["float", "floating point", "rounding", "precision"], ["decimal", "cents", "integer"]] },
      { file: "report/export.py", find: "INSERT INTO", question: "Walk me through this insert. What happens with a product called O'Brien's Lamp, or a hostile table name?", keywords: [["quote", "quoting", "apostrophe", "break", "breaks", "syntax error"], ["injection", "malicious", "hostile"], ["placeholder", "placeholders", "parameterized", "parameterised", "executemany", "validate"]] },
      { file: "report/parse.py", find: "rows = list(reader)", question: "How big a file can this handle? What would you change for a ten-gigabyte export?", keywords: [["memory", "ram", "list", "load"], ["stream", "streaming", "generator", "iterate", "incremental", "chunk"], ["aggregate", "running total", "one pass"]] },
    ],
  },
];

export const SAMPLE_BY_ID = new Map(SAMPLES.map((s) => [s.id, s]));

/** The 1-based line where a sample probe points, or undefined if the text has moved. */
export function lineOf(text: string | undefined, find: string): number | undefined {
  if (!text) return undefined;
  const i = text.split("\n").findIndex((l) => l.includes(find));
  return i < 0 ? undefined : i + 1;
}
