// The sample take-homes' code, one record of path to content per sample.
// Kept apart from samples.ts so the reference notes stay readable.

export const JOB_QUEUE_FILES: Record<string, string> = {
  "src/backoff.ts": `// Exponential backoff with "full jitter": a random delay between zero and
// base * 2^attempt, capped. The jitter spreads retries out, so a burst of
// failures doesn't retry in lockstep against a dependency that is struggling.
const BASE_MS = 500;
const CAP_MS = 60_000;

export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(CAP_MS, BASE_MS * 2 ** attempt);
  return Math.floor(random() * ceiling);
}
`,
  "src/handlers.ts": `import { registerHandler } from "./queue";

interface WelcomeEmail {
  userId: string;
  email: string;
}

interface Invoice {
  accountId: string;
  month: string;
}

const MAIL_API = process.env.MAIL_API_URL ?? "http://localhost:4010/send";

export function registerDefaultHandlers(): void {
  registerHandler<WelcomeEmail>("welcome-email", async (p) => {
    const res = await fetch(MAIL_API, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: p.email, template: "welcome", userId: p.userId }),
    });
    // A 5xx is worth retrying; the queue retries anything that throws.
    if (!res.ok) throw new Error("mail API returned " + res.status);
  });

  registerHandler<Invoice>("monthly-invoice", async (p) => {
    // Stand-in for real work: building the PDF takes a while.
    await new Promise((resolve) => setTimeout(resolve, 300 + Math.random() * 700));
    if (Math.random() < 0.2) throw new Error("invoice service timed out for " + p.accountId);
    console.log("invoice ready for " + p.accountId + " (" + p.month + ")");
  });
}
`,
  "src/index.ts": `import { registerDefaultHandlers } from "./handlers";
import { JobQueue } from "./queue";

registerDefaultHandlers();

const queue = new JobQueue({ concurrency: 3 });
queue.start();

for (let i = 0; i < 10; i++) {
  queue.enqueue("monthly-invoice", { accountId: "acct-" + i, month: "2026-09" });
}
queue.enqueue("welcome-email", { userId: "u1", email: "ada@example.com" }, { delayMs: 1000 });

const report = setInterval(() => {
  console.log("stats", queue.stats());
  queue.prune();
}, 2000);

process.on("SIGINT", async () => {
  clearInterval(report);
  console.log("shutting down, waiting for running jobs...");
  await queue.stop();
  process.exit(0);
});
`,
  "src/queue.ts": `import { randomUUID } from "node:crypto";
import { backoffDelay } from "./backoff";
import type { EnqueueOptions, Handler, Job, JobStatus, QueueOptions } from "./types";

// Every queue in the process shares one handler registry, so a handler only
// has to be registered once at startup.
const handlers: Record<string, Handler<any>> = {};

export function registerHandler<P>(type: string, handler: Handler<P>): void {
  if (handlers[type]) throw new Error("Handler already registered for " + type);
  handlers[type] = handler;
}

export class JobQueue {
  // TODO: persist jobs so a restart doesn't drop everything that's queued.
  private jobs = new Map<string, Job>();
  private running = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly concurrency: number;
  private readonly maxAttempts: number;
  private readonly pollMs: number;

  constructor(opts: QueueOptions = {}) {
    this.concurrency = opts.concurrency ?? 4;
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.pollMs = opts.pollMs ?? 250;
  }

  enqueue<P>(type: string, payload: P, opts: EnqueueOptions = {}): string {
    if (!handlers[type]) throw new Error("Unknown job type " + type);
    const now = Date.now();
    const job: Job<P> = {
      id: randomUUID(),
      type,
      payload,
      status: "queued",
      attempts: 0,
      maxAttempts: opts.maxAttempts ?? this.maxAttempts,
      runAt: now + (opts.delayMs ?? 0),
      createdAt: now,
    };
    this.jobs.set(job.id, job);
    return job.id;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.pollMs);
  }

  /** Stops picking up jobs and waits for the running ones to finish. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    while (this.running > 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  stats(): Record<JobStatus, number> {
    const counts: Record<JobStatus, number> = { queued: 0, running: 0, done: 0, dead: 0 };
    for (const job of this.jobs.values()) counts[job.status]++;
    return counts;
  }

  /** Puts a dead job back in the queue with a fresh set of attempts. */
  retryDead(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status !== "dead") return false;
    job.status = "queued";
    job.attempts = 0;
    job.runAt = Date.now();
    job.finishedAt = undefined;
    return true;
  }

  /** Removes finished jobs older than the retention window. */
  prune(olderThanMs = 3_600_000): number {
    const cutoff = Date.now() - olderThanMs;
    let removed = 0;
    for (const [id, job] of this.jobs) {
      if ((job.status === "done" || job.status === "dead") && (job.finishedAt ?? 0) < cutoff) {
        this.jobs.delete(id);
        removed++;
      }
    }
    return removed;
  }

  private tick(): void {
    const now = Date.now();
    for (const job of this.jobs.values()) {
      if (this.running >= this.concurrency) return;
      if (job.status === "queued" && job.runAt <= now) {
        void this.run(job);
      }
    }
  }

  private async run(job: Job): Promise<void> {
    const handler = handlers[job.type];
    job.status = "running";
    job.attempts++;
    this.running++;
    try {
      await handler(job.payload, job);
      job.status = "done";
      job.finishedAt = Date.now();
    } catch (err) {
      job.lastError = err instanceof Error ? err.message : String(err);
      if (job.attempts >= job.maxAttempts) {
        job.status = "dead";
        job.finishedAt = Date.now();
        console.error("job " + job.id + " (" + job.type + ") is dead after " + job.attempts + " attempts: " + job.lastError);
      } else {
        job.status = "queued";
        job.runAt = Date.now() + backoffDelay(job.attempts);
      }
    } finally {
      this.running--;
    }
  }
}
`,
  "src/types.ts": `export type JobStatus = "queued" | "running" | "done" | "dead";

export interface Job<P = unknown> {
  id: string;
  type: string;
  payload: P;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  /** Epoch milliseconds; the job is not picked up before this. */
  runAt: number;
  lastError?: string;
  createdAt: number;
  finishedAt?: number;
}

export type Handler<P = unknown> = (payload: P, job: Job<P>) => Promise<void>;

export interface QueueOptions {
  /** Jobs that may run at the same time. */
  concurrency?: number;
  /** Attempts before a job is marked dead. */
  maxAttempts?: number;
  /** How often to look for due jobs. */
  pollMs?: number;
}

export interface EnqueueOptions {
  delayMs?: number;
  maxAttempts?: number;
}
`,
  "README.md": `# jobq

An in-process background job queue for a Node service.

    npm start        # runs src/index.ts with a few demo jobs

## Design

- Jobs live in a \`Map\` inside the queue. The brief ruled out external
  services, so there is no Redis or database.
- A timer polls for due jobs every \`pollMs\` (250 ms by default) and starts
  as many as the concurrency limit allows.
- Failed jobs are retried with exponential backoff and full jitter, up to
  \`maxAttempts\`. After that they are marked \`dead\` and can be retried by hand.
- Delivery is at-least-once: a job whose handler fails after doing part of its
  work runs again, so handlers should be safe to repeat.
- Finished jobs are pruned after an hour so memory stays bounded.
`,
};

export const NOTES_API_FILES: Record<string, string> = {
  "server.js": `const http = require("node:http");
const routes = require("./src/routes");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Each route is [method, pattern, handler]; ":id" segments become params.
const table = [
  ["GET", "/notes", routes.listNotes],
  ["GET", "/notes/:id", routes.getNote],
  ["POST", "/notes", routes.createNote],
  ["PATCH", "/notes/:id", routes.updateNote],
  ["DELETE", "/notes/:id", routes.deleteNote],
];

function match(method, pathname) {
  const parts = pathname.split("/").filter(Boolean);
  for (const [m, pattern, handler] of table) {
    if (m !== method) continue;
    const want = pattern.split("/").filter(Boolean);
    if (want.length !== parts.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < want.length; i++) {
      if (want[i].startsWith(":")) params[want[i].slice(1)] = decodeURIComponent(parts[i]);
      else if (want[i] !== parts[i]) ok = false;
    }
    if (ok) return { handler, params };
  }
  return null;
}

function readJson(req) {
  // TODO: cap the body size; a huge request is buffered in full right now.
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "Body must be valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, data) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(data === undefined ? "" : JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const found = match(req.method, url.pathname);
  if (!found) return send(res, 404, { error: "Not found" });
  try {
    const body = req.method === "POST" || req.method === "PATCH" ? await readJson(req) : {};
    const ctx = { params: found.params, query: Object.fromEntries(url.searchParams), body, headers: req.headers };
    const { status, data } = await found.handler(ctx);
    send(res, status, data);
  } catch (err) {
    if (err instanceof HttpError || err.status) return send(res, err.status, { error: err.message });
    console.error(err);
    send(res, 500, { error: "Something went wrong" });
  }
});

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, () => console.log("notes-api on :" + port));
}

module.exports = { server, HttpError, match };
`,
  "src/routes.js": `const store = require("./store");
const { validateNote, parsePaging } = require("./validate");

const ADMIN_TOKEN = "nts_admin_7f3k29xq";

function notFound() {
  const err = new Error("Note not found");
  err.status = 404;
  return err;
}

async function listNotes({ query }) {
  const tags = query.tag ? query.tag.split(",").map((t) => t.trim()).filter(Boolean) : [];
  const { page, limit } = parsePaging(query);
  return { status: 200, data: store.list({ tags, q: query.q ?? "", page, limit }) };
}

async function getNote({ params }) {
  const note = store.get(params.id);
  if (!note) throw notFound();
  return { status: 200, data: note };
}

async function createNote({ body }) {
  const problems = validateNote(body);
  if (problems.length) {
    const err = new Error(problems.join("; "));
    err.status = 400;
    throw err;
  }
  const note = store.create({ title: body.title.trim(), body: body.body, tags: body.tags ?? [] });
  return { status: 201, data: note };
}

async function updateNote({ params, body }) {
  const note = store.update(params.id, body);
  if (!note) throw notFound();
  return { status: 200, data: note };
}

async function deleteNote({ params, headers }) {
  if (headers["x-admin-token"] !== ADMIN_TOKEN) {
    const err = new Error("Only admins can delete notes");
    err.status = 403;
    throw err;
  }
  if (!store.remove(params.id)) throw notFound();
  return { status: 204 };
}

module.exports = { listNotes, getNote, createNote, updateNote, deleteNote };
`,
  "src/store.js": `// In-memory note storage. Everything that touches the data goes through these
// functions, so a database could replace the Map without changing the routes.

const notes = new Map();
let nextId = 1;

function create({ title, body, tags = [] }) {
  const now = new Date().toISOString();
  const note = { id: String(nextId++), title, body, tags, createdAt: now, updatedAt: now };
  notes.set(note.id, note);
  return note;
}

function get(id) {
  return notes.get(id) ?? null;
}

function update(id, changes) {
  const note = notes.get(id);
  if (!note) return null;
  Object.assign(note, changes, { updatedAt: new Date().toISOString() });
  return note;
}

function remove(id) {
  return notes.delete(id);
}

/** Notes matching every wanted tag and the text query, newest first, one page at a time. */
function list({ tags = [], q = "", page = 1, limit = 20 }) {
  const needle = q.toLowerCase();
  const matches = [];
  for (const note of notes.values()) {
    let hasAll = true;
    for (const tag of tags) {
      if (!note.tags.includes(tag)) {
        hasAll = false;
        break;
      }
    }
    if (!hasAll) continue;
    if (needle && !note.title.toLowerCase().includes(needle) && !note.body.toLowerCase().includes(needle)) continue;
    matches.push(note);
  }
  matches.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const start = (page - 1) * limit;
  return { items: matches.slice(start, start + limit), total: matches.length, page, limit };
}

function clear() {
  notes.clear();
  nextId = 1;
}

module.exports = { create, get, update, remove, list, clear };
`,
  "src/validate.js": `const MAX_TITLE = 200;
const MAX_BODY = 20_000;
const MAX_TAGS = 10;

/** Returns a list of problems with a new note; empty means it's valid. */
function validateNote(input) {
  const problems = [];
  if (typeof input !== "object" || input === null) return ["Body must be an object"];
  if (typeof input.title !== "string" || !input.title.trim()) problems.push("title is required");
  else if (input.title.length > MAX_TITLE) problems.push("title is too long");
  if (typeof input.body !== "string") problems.push("body must be a string");
  else if (input.body.length > MAX_BODY) problems.push("body is too long");
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || !input.tags.every((t) => typeof t === "string")) problems.push("tags must be a list of strings");
    else if (input.tags.length > MAX_TAGS) problems.push("too many tags");
  }
  return problems;
}

function parsePaging(query) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  return { page, limit };
}

module.exports = { validateNote, parsePaging };
`,
  "test/store.test.js": `const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const store = require("../src/store");
const { validateNote } = require("../src/validate");

beforeEach(() => store.clear());

test("creates and reads a note", () => {
  const note = store.create({ title: "Groceries", body: "eggs, milk" });
  assert.equal(store.get(note.id).title, "Groceries");
  assert.deepEqual(note.tags, []);
});

test("filters by every tag and by text", () => {
  store.create({ title: "A", body: "alpha", tags: ["work", "urgent"] });
  store.create({ title: "B", body: "beta", tags: ["work"] });
  store.create({ title: "C", body: "gamma", tags: ["home"] });
  assert.equal(store.list({ tags: ["work"] }).total, 2);
  assert.equal(store.list({ tags: ["work", "urgent"] }).total, 1);
  assert.equal(store.list({ q: "GAM" }).items[0].title, "C");
});

test("pages newest first", () => {
  for (let i = 0; i < 25; i++) store.create({ title: "n" + i, body: "" });
  const second = store.list({ page: 2, limit: 10 });
  assert.equal(second.items.length, 10);
  assert.equal(second.total, 25);
});

test("rejects a note without a title", () => {
  assert.deepEqual(validateNote({ body: "x" }), ["title is required"]);
  assert.deepEqual(validateNote({ title: "ok", body: "x", tags: [1] }), ["tags must be a list of strings"]);
});
`,
  "README.md": `# notes-api

A small REST API for notes, on Node's built-in \`http\` module with no
dependencies.

    node server.js          # listens on PORT or 3000
    node --test             # runs the tests

## Endpoints

| Method | Path         | Notes                                              |
| ------ | ------------ | -------------------------------------------------- |
| GET    | /notes       | \`?tag=a,b&q=text&page=2&limit=20\`, newest first     |
| GET    | /notes/:id   |                                                    |
| POST   | /notes       | \`{ title, body, tags? }\`                           |
| PATCH  | /notes/:id   | any subset of the fields                           |
| DELETE | /notes/:id   | needs \`x-admin-token\`                              |

Errors are always \`{ "error": "message" }\` with a matching status code.

Data is kept in memory behind \`src/store.js\`, so swapping in a database means
reimplementing one module.
`,
};

export const CSV_REPORT_FILES: Record<string, string> = {
  "report/aggregate.py": `"""Groups sales and works out totals and the best-selling products per group."""
from collections import defaultdict
from dataclasses import dataclass


@dataclass
class GroupSummary:
    key: str
    revenue: float
    units: int
    orders: int
    top_products: list


def group_key(sale, by: str) -> str:
    if by == "region":
        return sale.region
    if by == "month":
        return sale.day.strftime("%Y-%m")
    raise ValueError("unknown grouping: " + by)


def summarize(sales: list, by: str) -> list:
    groups = defaultdict(list)
    for sale in sales:
        groups[group_key(sale, by)].append(sale)

    summaries = []
    for key, items in groups.items():
        products = []
        for sale in items:
            found = False
            for entry in products:
                if entry[0] == sale.product:
                    entry[1] += sale.total
                    found = True
                    break
            if not found:
                products.append([sale.product, sale.total])
        products.sort(key=lambda p: p[1], reverse=True)
        summaries.append(
            GroupSummary(
                key=key,
                revenue=round(sum(s.total for s in items), 2),
                units=sum(s.quantity for s in items),
                orders=len(items),
                top_products=[(name, round(total, 2)) for name, total in products[:3]],
            )
        )
    summaries.sort(key=lambda s: s.key)
    return summaries


def grand_total(summaries: list) -> float:
    return round(sum(s.revenue for s in summaries), 2)
`,
  "report/cli.py": `"""Command-line entry point: python -m report.cli sales.csv --group-by region"""
import argparse
import sys

from .aggregate import grand_total, summarize
from .export import export_sales
from .parse import read_sales
from .render import to_csv, to_markdown


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Summarize a sales CSV by region or month.")
    p.add_argument("path", help="CSV file with date,region,product,quantity,unit_price")
    p.add_argument("--group-by", choices=["region", "month"], default="region")
    p.add_argument("--format", choices=["md", "csv"], default="md")
    p.add_argument("--export-db", help="also write the parsed rows to this SQLite file")
    p.add_argument("--table", default="sales", help="table name for --export-db")
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    try:
        result = read_sales(args.path)
    except FileNotFoundError:
        print("no such file: " + args.path, file=sys.stderr)
        return 2
    except ValueError as e:
        print("can't read " + args.path + ": " + str(e), file=sys.stderr)
        return 2

    if not result.sales:
        print("no usable rows found", file=sys.stderr)
        return 1

    summaries = summarize(result.sales, args.group_by)
    if args.format == "csv":
        sys.stdout.write(to_csv(summaries, args.group_by))
    else:
        print(to_markdown(summaries, args.group_by, grand_total(summaries)))

    if args.export_db:
        n = export_sales(result.sales, args.export_db, args.table)
        print("exported " + str(n) + " rows to " + args.export_db, file=sys.stderr)
    if result.skipped:
        print("skipped " + str(result.skipped) + " unreadable rows", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
`,
  "report/export.py": `"""Optional export of the parsed rows to SQLite, for ad-hoc queries later."""
import sqlite3


def export_sales(sales: list, db_path: str, table: str) -> int:
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute(
        f"CREATE TABLE IF NOT EXISTS {table} (day TEXT, region TEXT, product TEXT, quantity INTEGER, unit_price REAL)"
    )
    for s in sales:
        cur.execute(
            f"INSERT INTO {table} VALUES ('{s.day.isoformat()}', '{s.region}', '{s.product}', {s.quantity}, {s.unit_price})"
        )
    conn.commit()
    conn.close()
    return len(sales)
`,
  "report/parse.py": `"""Reads the sales CSV into Sale records, skipping rows it can't make sense of."""
import csv
from dataclasses import dataclass
from datetime import date, datetime

REQUIRED = ("date", "region", "product", "quantity", "unit_price")


@dataclass(frozen=True)
class Sale:
    day: date
    region: str
    product: str
    quantity: int
    unit_price: float

    @property
    def total(self) -> float:
        return self.quantity * self.unit_price


@dataclass
class ParseResult:
    sales: list
    skipped: int


def parse_row(row: dict) -> Sale | None:
    try:
        day = datetime.strptime(row["date"].strip(), "%Y-%m-%d").date()
        quantity = int(row["quantity"])
        price = float(row["unit_price"].replace("$", "").replace(",", ""))
    except (KeyError, ValueError, AttributeError):
        return None
    region = (row.get("region") or "").strip().title()
    product = (row.get("product") or "").strip()
    if not region or not product or quantity <= 0 or price < 0:
        return None
    return Sale(day, region, product, quantity, price)


def read_sales(path: str) -> ParseResult:
    with open(path, newline="", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        missing = [c for c in REQUIRED if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError("missing columns: " + ", ".join(missing))
        rows = list(reader)
    sales = []
    skipped = 0
    for row in rows:
        sale = parse_row(row)
        if sale is None:
            skipped += 1
        else:
            sales.append(sale)
    return ParseResult(sales, skipped)
`,
  "report/render.py": `"""Turns group summaries into a Markdown table or CSV text."""
import csv
import io


def money(x: float) -> str:
    return "\${:,.2f}".format(x)


def to_markdown(summaries: list, by: str, total: float) -> str:
    lines = [
        "| " + by.title() + " | Revenue | Units | Orders | Top products |",
        "| --- | ---: | ---: | ---: | --- |",
    ]
    for s in summaries:
        top = ", ".join(name + " (" + money(t) + ")" for name, t in s.top_products)
        lines.append("| {} | {} | {} | {} | {} |".format(s.key, money(s.revenue), s.units, s.orders, top))
    lines.append("")
    lines.append("Total revenue: " + money(total))
    return "\\n".join(lines)


def to_csv(summaries: list, by: str) -> str:
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow([by, "revenue", "units", "orders", "top_products"])
    for s in summaries:
        writer.writerow([s.key, "%.2f" % s.revenue, s.units, s.orders, "; ".join(n for n, _ in s.top_products)])
    return out.getvalue()
`,
  "tests/test_aggregate.py": `import unittest
from datetime import date

from report.aggregate import grand_total, summarize
from report.parse import Sale, parse_row


def sale(region, product, qty, price, day=date(2026, 3, 14)):
    return Sale(day, region, product, qty, price)


class SummarizeTest(unittest.TestCase):
    def test_groups_by_region_with_top_products(self):
        sales = [
            sale("West", "Lamp", 2, 30.0),
            sale("West", "Desk", 1, 200.0),
            sale("West", "Lamp", 1, 30.0),
            sale("East", "Chair", 4, 50.0),
        ]
        out = summarize(sales, "region")
        self.assertEqual([s.key for s in out], ["East", "West"])
        west = out[1]
        self.assertEqual(west.revenue, 290.0)
        self.assertEqual(west.top_products[0], ("Desk", 200.0))
        self.assertEqual(grand_total(out), 490.0)

    def test_groups_by_month(self):
        out = summarize([sale("West", "Lamp", 1, 10.0, date(2026, 1, 5)), sale("West", "Lamp", 1, 10.0, date(2026, 2, 5))], "month")
        self.assertEqual([s.key for s in out], ["2026-01", "2026-02"])


class ParseRowTest(unittest.TestCase):
    def test_parses_prices_with_symbols(self):
        row = {"date": "2026-03-14", "region": " west ", "product": "Lamp", "quantity": "2", "unit_price": "$1,030.50"}
        self.assertEqual(parse_row(row), Sale(date(2026, 3, 14), "West", "Lamp", 2, 1030.5))

    def test_rejects_bad_rows(self):
        self.assertIsNone(parse_row({"date": "14/03/2026", "region": "W", "product": "x", "quantity": "1", "unit_price": "1"}))
        self.assertIsNone(parse_row({"date": "2026-03-14", "region": "W", "product": "x", "quantity": "0", "unit_price": "1"}))


if __name__ == "__main__":
    unittest.main()
`,
  "README.md": `# salesreport

Summarizes a CSV of sales by region or by month. Python 3.10+, standard
library only.

    python -m report.cli sales.csv --group-by region
    python -m report.cli sales.csv --group-by month --format csv > out.csv
    python -m report.cli sales.csv --export-db sales.db --table sales_2026

Input columns: \`date,region,product,quantity,unit_price\`. Rows that can't be
parsed are skipped and counted; the count is printed at the end.

Run the tests with \`python -m unittest tests.test_aggregate\`.
`,
};
