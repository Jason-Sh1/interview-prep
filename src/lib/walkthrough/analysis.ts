// Heuristic static analysis for walkthrough rounds: reads the candidate's files
// (JS/TS and Python understood best) and turns what it finds into probes the
// interviewer can ask about. Pure and deterministic. It errs on the side of
// questions, not verdicts: a "finding" is something worth defending, not a bug.
import { excerpt, langOf, sortedPaths, type Lang } from "./artifact";

export const FINDING_KINDS = [
  "secret",
  "sql",
  "eval",
  "input-validation",
  "concurrency",
  "error-handling",
  "global-state",
  "nested-loops",
  "long-function",
  "no-tests",
  "todo",
  "magic-number",
] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export const GENERIC_KINDS = ["structure", "tradeoffs", "testing", "scale", "deploy", "more-time"] as const;
export type GenericKind = (typeof GENERIC_KINDS)[number];

export type ProbeKind = FindingKind | GenericKind | "sample";

export interface Probe {
  /** Stable within a round: kind, file and line. */
  id: string;
  kind: ProbeKind;
  /** A short label for the report. */
  title: string;
  file?: string;
  /** 1-based. */
  line?: number;
  /** The quoted code, briefly. */
  snippet?: string;
  /** The question itself, without the location (so it can be matched in the transcript). */
  question: string;
  /** Keyword groups a good answer touches; any phrase in a group counts. */
  keywords: string[][];
  /** Higher is asked first. */
  rank: number;
}

const RANK: Record<ProbeKind, number> = {
  secret: 96,
  sql: 95,
  eval: 94,
  sample: 90,
  "input-validation": 82,
  concurrency: 80,
  "error-handling": 76,
  "global-state": 72,
  "nested-loops": 68,
  "long-function": 62,
  "no-tests": 58,
  todo: 52,
  "magic-number": 40,
  structure: 20,
  tradeoffs: 19,
  testing: 18,
  scale: 17,
  deploy: 16,
  "more-time": 15,
};

export const KIND_TITLE: Record<ProbeKind, string> = {
  secret: "Hard-coded secret",
  sql: "SQL built from strings",
  eval: "Dynamic code execution",
  "input-validation": "Input validation",
  concurrency: "Concurrency and shared state",
  "error-handling": "Error handling",
  "global-state": "Global mutable state",
  "nested-loops": "Nested loops (complexity)",
  "long-function": "Long function",
  "no-tests": "No tests",
  todo: "Unfinished work (TODO)",
  "magic-number": "Magic number",
  structure: "Why this structure",
  tradeoffs: "Trade-offs",
  testing: "Testing strategy",
  scale: "Scaling",
  deploy: "Deploying and monitoring",
  "more-time": "What you'd change with more time",
  sample: "Design decision",
};

const KW = {
  secret: [["environment variable", "env var", "env", "process.env", "os.environ"], ["secret manager", "vault", "secrets manager", "kms", "parameter store"], ["rotate", "rotation", "revoke"], ["git", "commit", "history", "repo", "leak", "leaked"]],
  sql: [["injection", "sql injection", "inject"], ["parameterized", "parameterised", "prepared statement", "placeholder", "placeholders", "bind", "bound parameters"], ["escape", "escaping", "sanitize", "sanitise", "whitelist", "allowlist"], ["orm", "query builder"]],
  eval: [["injection", "arbitrary code", "remote code", "security", "untrusted"], ["parse", "parser", "json.parse", "ast", "literal_eval", "whitelist", "allowlist"], ["sandbox", "isolate"]],
  validation: [["validate", "validation", "validated", "schema", "zod", "joi", "pydantic", "check", "checks"], ["malformed", "malicious", "invalid", "bad input", "untrusted", "garbage"], ["400", "bad request", "reject", "error message", "raise"], ["type", "types", "typeof", "isinstance", "length", "limit", "range"]],
  concurrency: [["race", "race condition", "concurrent", "concurrency", "at the same time", "simultaneous"], ["lock", "mutex", "atomic", "transaction", "semaphore", "queue"], ["idempotent", "idempotency", "twice", "duplicate", "exactly once", "at least once"], ["shared", "shared state", "single threaded", "event loop", "thread", "threads"]],
  errors: [["error", "errors", "exception", "exceptions", "fail", "fails", "failure", "throws", "raise"], ["catch", "try", "except", "handle", "handled", "propagate", "propagates", "bubble"], ["retry", "retries", "fallback", "timeout", "log", "logs", "logging", "alert"], ["user", "caller", "status code", "message", "500", "exit code"]],
  global: [["global", "module level", "module-level", "singleton", "shared"], ["test", "tests", "testing", "reset", "isolation"], ["instance", "instances", "multiple", "process", "processes", "horizontal", "scale"], ["inject", "injection", "dependency injection", "pass in", "constructor", "class", "parameter"]],
  loops: [["o(n", "o(n^2)", "o(n²)", "quadratic", "n squared", "complexity", "big o", "linear"], ["map", "dict", "dictionary", "hash", "hash map", "set", "index", "lookup", "counter"], ["small", "size", "sizes", "large", "scale", "rows", "items", "thousand", "million"]],
  long: [["split", "extract", "break up", "break it up", "refactor", "smaller", "helper", "helpers"], ["responsibility", "responsibilities", "single responsibility", "does too much", "readable", "readability"], ["test", "tests", "testable"]],
  tests: [["unit test", "unit tests", "test", "tests", "testing"], ["mock", "mocks", "stub", "fake", "fixture", "fixtures"], ["edge case", "edge cases", "failure case", "error case", "boundary"], ["integration", "end to end", "e2e", "ci"]],
  todo: [["because", "time", "scope", "priority", "deadline", "ran out"], ["finish", "would", "next", "plan", "need", "needs"], ["risk", "impact", "matters", "important"]],
  magic: [["constant", "named constant", "config", "configuration", "configurable", "environment", "setting", "option"], ["because", "chose", "picked", "measured", "tuned", "default", "arbitrary"]],
  structure: [["because", "so that", "separate", "separation", "responsibility", "responsibilities"], ["module", "modules", "layer", "layers", "file", "files", "boundary", "interface"], ["coupling", "decoupled", "cohesion", "swap", "replace", "simple", "simplicity"]],
  tradeoffs: [["trade-off", "tradeoff", "trade off", "instead of", "rather than", "versus", "vs"], ["because", "the cost", "downside", "upside", "at the expense", "in exchange"], ["simple", "simplicity", "performance", "time", "complexity", "flexibility"]],
  scale: [["bottleneck", "breaks", "break first", "memory", "cpu", "latency", "throughput"], ["cache", "caching", "index", "shard", "partition", "stream", "streaming", "batch", "paginate"], ["horizontal", "replica", "replicas", "load balancer", "workers", "queue", "database"]],
  deploy: [["deploy", "container", "docker", "kubernetes", "serverless", "ci", "pipeline", "cloud"], ["monitor", "monitoring", "metrics", "logs", "logging", "tracing", "dashboard"], ["alert", "alerts", "alerting", "slo", "error rate", "latency", "on call", "pager"], ["rollback", "roll back", "canary", "health check", "feature flag"]],
  moreTime: [["would", "i'd", "change", "improve", "refactor", "add", "replace", "rewrite"], ["test", "tests", "error handling", "validation", "docs", "persistence", "performance"], ["because", "first", "priority", "most"]],
};

const TEST_PATH = /(^|\/)(tests?|__tests__|spec|specs)\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]*\.py$|_test\.(py|go)$|(^|\/)conftest\.py$/i;
export const isTestPath = (p: string) => TEST_PATH.test(p);
const isCode = (p: string) => /\.(m|c)?(j|t)sx?$|\.pyw?$|\.(go|java|rb|rs|kt|cs|php|swift|scala|c|cc|cpp|h)$/i.test(p);

/** The line with comments (and, optionally, string contents) blanked out, keeping its length. */
function stripper(lang: Lang) {
  let inBlock = false;
  let inTriple: string | null = null;
  return (line: string, keepStrings = false): string => {
    let out = "";
    let i = 0;
    while (i < line.length) {
      if (inBlock) {
        const end = line.indexOf("*/", i);
        if (end < 0) return out + " ".repeat(line.length - i);
        out += " ".repeat(end + 2 - i);
        i = end + 2;
        inBlock = false;
        continue;
      }
      if (inTriple) {
        const end = line.indexOf(inTriple, i);
        if (end < 0) return out + " ".repeat(line.length - i);
        out += " ".repeat(end + 3 - i);
        i = end + 3;
        inTriple = null;
        continue;
      }
      const c = line[i];
      const two = line.slice(i, i + 2);
      if (lang !== "python" && two === "//") return out + " ".repeat(line.length - i);
      if (lang !== "python" && two === "/*") {
        inBlock = true;
        continue;
      }
      if (c === "#" && lang !== "js") return out + " ".repeat(line.length - i);
      if (lang === "python" && (line.startsWith('"""', i) || line.startsWith("'''", i))) {
        inTriple = line.slice(i, i + 3);
        out += "   ";
        i += 3;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += line[j] === "\\" ? 2 : 1;
        const body = line.slice(i, Math.min(j + 1, line.length));
        out += keepStrings ? body : c + " ".repeat(Math.max(0, body.length - 2)) + (j < line.length ? c : "");
        i = j + 1;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  };
}

const indentOf = (s: string) => {
  const m = /^[ \t]*/.exec(s)![0];
  return m.replace(/\t/g, "    ").length;
};

interface FileView {
  path: string;
  lang: Lang;
  raw: string[];
  /** Comments and string contents blanked. */
  code: string[];
  /** Comments blanked, strings kept. */
  codeStr: string[];
  test: boolean;
}

function view(path: string, text: string): FileView {
  const lang = langOf(path);
  const raw = text.split("\n");
  const s1 = stripper(lang);
  const s2 = stripper(lang);
  return { path, lang, raw, code: raw.map((l) => s1(l)), codeStr: raw.map((l) => s2(l, true)), test: isTestPath(path) };
}

const firstLine = (lines: string[], re: RegExp) => lines.findIndex((l) => re.test(l));

export interface Finding extends Probe {
  kind: FindingKind;
}

function finding(kind: FindingKind, f: FileView, i: number, question: string, keywords: string[][]): Finding {
  return {
    id: `${kind}:${f.path}:${i + 1}`,
    kind,
    title: KIND_TITLE[kind],
    file: f.path,
    line: i + 1,
    snippet: excerpt(f.raw[i] ?? ""),
    question,
    keywords,
    rank: RANK[kind],
  };
}

// --- Individual checks. Each returns at most one finding per file. ---

const SECRET_RE = /\b([A-Za-z_]*(?:api[_-]?key|secret|password|passwd|token|private[_-]?key|access[_-]?key)[A-Za-z_]*)\b["']?\s*[:=]\s*["']([^"'\s]{6,})["']/i;
const SECRET_SHAPES = /\b(sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|xox[bp]-[A-Za-z0-9-]{10,})\b/;
const PLACEHOLDER = /^(x+|\*+|changeme|your[_-].*|<.*>|example.*|placeholder|dummy|test.*|fake.*|\.\.\.)$/i;

function checkSecret(f: FileView): Finding | null {
  if (f.test) return null;
  for (let i = 0; i < f.raw.length; i++) {
    const m = SECRET_RE.exec(f.raw[i]);
    if ((m && !PLACEHOLDER.test(m[2]) && !/process\.env|os\.environ|getenv/.test(f.raw[i])) || SECRET_SHAPES.test(f.raw[i])) {
      const name = m?.[1] ?? "a credential";
      return finding("secret", f, i, `${name} looks like a credential written into the code. How should secrets be handled here, and what would you do now that it's in the repo?`, KW.secret);
    }
  }
  return null;
}

const SQL_RE = /\bselect\b[\s\S]*\bfrom\b|\binsert\s+into\b|\bupdate\s+[\w."`[\]{}$]+\s+set\b|\bdelete\s+from\b|\bcreate\s+table\b/i;
const INTERP_JS = /\$\{|["'`]\s*\+|\+\s*["'`]/;
const INTERP_PY = /\bf["']|\.format\(|["']\s*%\s*[\w(]|["']\s*\+|\+\s*["']/;

function checkSql(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  const interp = f.lang === "python" ? INTERP_PY : INTERP_JS;
  for (let i = 0; i < f.codeStr.length; i++) {
    const l = f.codeStr[i];
    if (SQL_RE.test(l) && interp.test(l)) {
      return finding("sql", f, i, "This builds a SQL statement by pasting values into a string. What's the risk there, and how would you write it instead?", KW.sql);
    }
  }
  return null;
}

function checkEval(f: FileView): Finding | null {
  if (f.test) return null;
  const re = f.lang === "python" ? /(?<![.\w])(eval|exec)\s*\(/ : f.lang === "js" ? /(?<![.\w])eval\s*\(|\bnew\s+Function\s*\(/ : null;
  if (!re) return null;
  const i = firstLine(f.code, re);
  return i < 0 ? null : finding("eval", f, i, "This runs code built at runtime. Why was that needed, and what stops someone from running whatever they like through it?", KW.eval);
}

const INPUT_JS = /\breq\.(body|query|params)\b|\bprocess\.argv\b|\bJSON\.parse\s*\(|\bctx\.(body|query|params)\b|\bsearchParams\b/;
const INPUT_PY = /\brequest\.(json|args|form|get_json|data|values)\b|\bsys\.argv\b|(?<![.\w])input\s*\(|\bjson\.loads?\s*\(/;
const VALIDATES_JS = /\b(validate\w*|schema|zod|joi|yup|ajv|safeParse|typeof\s|Number\.is(Finite|Integer|NaN)|isNaN|Array\.isArray|instanceof)\b/;
const VALIDATES_PY = /\b(argparse|isinstance|validate\w*|pydantic|schema|raise\s+ValueError|marshmallow|TypeAdapter)\b/;

function checkInput(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  const [src, ok] = f.lang === "js" ? [INPUT_JS, VALIDATES_JS] : [INPUT_PY, VALIDATES_PY];
  const i = firstLine(f.code, src);
  if (i < 0 || f.code.some((l) => ok.test(l))) return null;
  return finding("input-validation", f, i, "Where does this input get validated? What happens if it's missing, the wrong type, or deliberately malicious?", KW.validation);
}

const CONC_JS = /\b(setInterval|Promise\.(all|race|allSettled|any)|new\s+Worker|cluster\.fork|worker_threads)\b/;
const CONC_PY = /\b(threading|Thread\s*\(|asyncio\.(gather|create_task|run)|ThreadPoolExecutor|ProcessPoolExecutor|multiprocessing)\b/;

function checkConcurrency(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  const i = firstLine(f.code, f.lang === "js" ? CONC_JS : CONC_PY);
  if (i < 0) return null;
  return finding("concurrency", f, i, "This does work concurrently. What state is shared between those pieces of work, and what could race or run twice?", KW.concurrency);
}

const RISKY_JS = /\bawait\b|\bfetch\s*\(|\bJSON\.parse\s*\(|\bfs\.\w+|\b(readFileSync|writeFileSync)\b|\.query\s*\(/;
const HANDLED_JS = /\btry\s*\{|\.catch\s*\(/;
const RISKY_PY = /(?<![.\w])open\s*\(|\bjson\.loads?\s*\(|\brequests\.\w+\s*\(|\burlopen\s*\(|\.execute\s*\(|\bsubprocess\.\w+\s*\(/;
const HANDLED_PY = /^\s*(try\s*:|except\b|with\s+suppress)/;

function checkErrors(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  const [risky, handled] = f.lang === "js" ? [RISKY_JS, HANDLED_JS] : [RISKY_PY, HANDLED_PY];
  const i = firstLine(f.code, risky);
  if (i < 0 || f.code.some((l) => handled.test(l))) return null;
  return finding("error-handling", f, i, "What happens when this call fails? Where does the error go, and what does the user or caller see?", KW.errors);
}

const GLOBAL_JS = /^(?:export\s+)?(?:(?:let|var)\s+([A-Za-z_$][\w$]*)|const\s+([a-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:\[|\{|new\s+(?:Map|Set|Array|WeakMap)\b))/;
const GLOBAL_PY = /^([a-z_][a-z0-9_]*)\s*(?::[^=]+)?=\s*(?:\[|\{|dict\(|set\(|list\(|defaultdict\(|OrderedDict\(|Counter\()/;

function checkGlobal(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  for (let i = 0; i < f.code.length; i++) {
    const l = f.code[i];
    if (/^\s/.test(l)) {
      const g = f.lang === "python" ? /^\s+global\s+(\w+)/.exec(l) : null;
      if (g) return finding("global-state", f, i, `This function rebinds the global ${g[1]}. What does module-level mutable state mean for tests, for running more than one instance, and for concurrent requests?`, KW.global);
      continue;
    }
    const m = (f.lang === "js" ? GLOBAL_JS : GLOBAL_PY).exec(l);
    if (m && !/Object\.freeze|module\.exports/.test(l)) {
      const name = m[1] ?? m[2];
      return finding("global-state", f, i, `${name} is module-level mutable state. What does that mean for tests, for running more than one instance, and for concurrent requests?`, KW.global);
    }
  }
  return null;
}

const LOOP_JS = /^\s*(?:for\s*(?:await\s*)?\(|while\s*\(|do\s*\{)|\.(?:forEach|map|filter|reduce|some|every|find|findIndex|flatMap|includes|indexOf)\s*\(/;
const LOOP_PY = /^\s*(?:async\s+)?(?:for\s+.+\s+in\s+|while\s+)/;

function checkNestedLoops(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  const loop = f.lang === "js" ? LOOP_JS : LOOP_PY;
  const stack: number[] = [];
  for (let i = 0; i < f.code.length; i++) {
    const l = f.code[i];
    if (!l.trim()) continue;
    const ind = indentOf(l);
    while (stack.length && stack[stack.length - 1] >= ind) stack.pop();
    const comprehension = f.lang === "python" && (l.match(/\bfor\b\s+\w+(?:\s*,\s*\w+)*\s+in\b/g) ?? []).length >= 2;
    const isLoop = loop.test(l);
    if ((isLoop && stack.length) || comprehension) {
      return finding("nested-loops", f, i, "There's a loop inside a loop here. What's the time complexity, and does it matter at the sizes you expect?", KW.loops);
    }
    // Only statement-level loops open a block; a .map() mid-expression is checked but not stacked.
    if (isLoop && (f.lang === "python" || /^\s*(for|while|do)\b|\.(forEach|map|filter|reduce|some|every|flatMap)\s*\([^)]*(=>|function)\s*\{?\s*$/.test(l))) stack.push(ind);
  }
  return null;
}

const FN_JS = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[(<]/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/,
  /^\s*(?:(?:public|private|protected|static|async|override|readonly)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/,
];
const NOT_FN = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with", "else"]);
export const LONG_FUNCTION = 40;

/** Functions with their non-blank line counts. */
export function functionLengths(path: string, text: string): { name: string; line: number; length: number }[] {
  const f = view(path, text);
  const out: { name: string; line: number; length: number }[] = [];
  if (f.lang === "python") {
    for (let i = 0; i < f.code.length; i++) {
      const m = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(/.exec(f.code[i]);
      if (!m) continue;
      const ind = indentOf(m[1]);
      let end = i + 1;
      let n = 0;
      // Skip the rest of a multi-line signature.
      while (end < f.code.length && !/:\s*$/.test(f.code[end - 1]) && end - i < 10) end++;
      for (; end < f.code.length; end++) {
        const l = f.code[end];
        if (!l.trim()) continue;
        if (indentOf(l) <= ind) break;
        n++;
      }
      out.push({ name: m[2], line: i + 1, length: n + 1 });
    }
    return out;
  }
  if (f.lang !== "js") return out;
  for (let i = 0; i < f.code.length; i++) {
    const l = f.code[i];
    let name: string | null = null;
    for (const re of FN_JS) {
      const m = re.exec(l);
      if (m && !NOT_FN.has(m[1])) {
        name = m[1];
        break;
      }
    }
    if (!name) continue;
    // Find the opening brace on this line or the next two, then match braces.
    let depth = 0;
    let opened = false;
    let n = 0;
    let j = i;
    for (; j < f.code.length; j++) {
      const row = f.code[j];
      if (row.trim()) n++;
      for (const ch of row) {
        if (ch === "{") {
          depth++;
          opened = true;
        } else if (ch === "}") depth--;
      }
      if (opened && depth <= 0) break;
      if (!opened && j - i >= 2) break;
    }
    if (opened) out.push({ name, line: i + 1, length: n });
  }
  return out;
}

function checkLong(f: FileView, text: string): Finding | null {
  if (f.test || f.lang === "other") return null;
  const long = functionLengths(f.path, text)
    .filter((x) => x.length > LONG_FUNCTION)
    .sort((a, b) => b.length - a.length)[0];
  if (!long) return null;
  return finding("long-function", f, long.line - 1, `${long.name} runs to about ${long.length} lines. Walk me through it: would you split it up, and where?`, KW.long);
}

const TODO_RE = /\b(TODO|FIXME|HACK|XXX)\b[:\s-]*(.*)/;

function checkTodo(f: FileView): Finding | null {
  const i = firstLine(f.raw, TODO_RE);
  if (i < 0) return null;
  const m = TODO_RE.exec(f.raw[i])!;
  const what = excerpt(m[2].replace(/\*\/\s*$/, ""), 70);
  return finding("todo", f, i, `There's a ${m[1]} left here${what ? `: "${what}"` : ""}. Why did you leave it, and what would it take to finish?`, KW.todo);
}

const CONST_DEF_JS = /^\s*(?:export\s+)?(?:const|readonly|static\s+readonly)\s+[A-Z][A-Z0-9_]*\s*(?::[^=]+)?=/;
const CONST_DEF_PY = /^[A-Z][A-Z0-9_]*\s*(?::[^=]+)?=/;
const BORING = new Set([0, 1, 2, 10, 100, 1000, 80, 443, 3000, 5000, 8000, 8080, 200, 201, 204, 301, 302, 400, 401, 403, 404, 409, 422, 500, 503]);

function checkMagic(f: FileView): Finding | null {
  if (f.test || f.lang === "other") return null;
  const constDef = f.lang === "js" ? CONST_DEF_JS : CONST_DEF_PY;
  for (let i = 0; i < f.code.length; i++) {
    const l = f.code[i];
    if (constDef.test(l) || /^\s*(import|from|export\s+\*|#include)\b/.test(l)) continue;
    for (const m of l.matchAll(/(?<![\w.$#])(\d[\d_]*(?:\.\d+)?)(?![\w.])/g)) {
      const n = Number(m[1].replace(/_/g, ""));
      if (BORING.has(n)) continue;
      // Skip array indexes like xs[3], and versions or dates.
      if (l[m.index! - 1] === "[" && l[m.index! + m[1].length] === "]") continue;
      if (n >= 1900 && n <= 2100 && Number.isInteger(n)) continue;
      return finding("magic-number", f, i, `Where does the ${m[1]} here come from? Would you keep it as a bare number?`, KW.magic);
    }
  }
  return null;
}

/** Everything the scan found, most important first, capped so the list stays useful. */
export function analyzeFiles(files: Record<string, string>, cap = 12): Finding[] {
  const paths = sortedPaths(files);
  const views = paths.map((p) => view(p, files[p]));
  const found: Finding[] = [];
  for (const f of views) {
    const checks = [checkSecret, checkSql, checkEval, checkInput, checkConcurrency, checkErrors, checkGlobal, checkNestedLoops, checkTodo, checkMagic];
    for (const c of checks) {
      const x = c(f);
      if (x) found.push(x);
    }
    const long = checkLong(f, files[f.path]);
    if (long) found.push(long);
  }
  const code = paths.filter(isCode);
  if (code.length && !code.some(isTestPath)) {
    found.push({
      id: "no-tests",
      kind: "no-tests",
      title: KIND_TITLE["no-tests"],
      question: "I don't see any tests. How would you test this, and what would you test first?",
      keywords: KW.tests,
      rank: RANK["no-tests"],
    });
  }
  // At most two of a kind, so one noisy check doesn't crowd out the rest.
  const perKind = new Map<string, number>();
  return found
    .sort((a, b) => b.rank - a.rank || (a.file ?? "").localeCompare(b.file ?? "") || (a.line ?? 0) - (b.line ?? 0))
    .filter((x) => {
      const n = perKind.get(x.kind) ?? 0;
      perKind.set(x.kind, n + 1);
      return n < 2;
    })
    .slice(0, cap);
}

/** The questions every walkthrough can use, after the code-specific ones. */
export function genericProbes(hasTests: boolean): Probe[] {
  const g = (kind: GenericKind, question: string, keywords: string[][]): Probe => ({ id: `generic:${kind}`, kind, title: KIND_TITLE[kind], question, keywords, rank: RANK[kind] });
  return [
    g("structure", "Why did you structure it this way, with these files and boundaries? What did you consider instead?", KW.structure),
    g("tradeoffs", "What's one trade-off you made on purpose, something you chose knowing it had a cost?", KW.tradeoffs),
    ...(hasTests ? [g("testing", "Talk me through how you tested this. What isn't covered that worries you?", KW.tests)] : []),
    g("scale", "Say the load or the data grew a hundred times. What breaks first, and what would you change?", KW.scale),
    g("deploy", "How would you deploy and monitor this in production? What would you alert on?", KW.deploy),
    g("more-time", "If you had another week on this, what would you change first, and why?", KW.moreTime),
  ];
}

export const hasTests = (files: Record<string, string>) => Object.keys(files).some((p) => isCode(p) && isTestPath(p));

/** The interviewer's spoken pointer to a probe's location, or "" for a generic probe. */
export function probeLead(p: Pick<Probe, "file" | "line" | "snippet">): string {
  if (!p.file) return "";
  const name = p.file.split("/").pop();
  if (!p.line) return `Looking at ${name}: `;
  return `In ${name}, line ${p.line}${p.snippet ? `, where it says "${p.snippet}"` : ""}: `;
}
