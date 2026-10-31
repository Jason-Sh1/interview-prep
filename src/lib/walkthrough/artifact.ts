// The code under discussion in a walkthrough round: a few files plus what the
// project is for. Built-in samples start from their own files; "bring your own"
// rounds start from what the candidate pastes. Safe to import from the browser.
import { z } from "zod";

export const MAX_FILES = 20;
export const MAX_TOTAL_BYTES = 200_000;
export const MAX_PATH = 200;

const bytes = (s: string) => new TextEncoder().encode(s).length;

/** A relative path such as src/queue.ts: no leading slash, no "..", no odd characters. */
export const pathSchema = z
  .string()
  .trim()
  .min(1, "Every file needs a path")
  .max(MAX_PATH, "That path is too long")
  .regex(/^[\w@+-][\w@+ ./-]*$/, "Use a relative path like src/app.ts (letters, digits, - _ . / only)")
  .refine((p) => !p.split("/").some((seg) => seg === ".." || seg === ""), "Paths can't contain '..' or empty segments");

export const walkthroughArtifactSchema = z
  .object({
    title: z.string().trim().min(1, "Give it a title").max(120),
    description: z.string().max(2_000),
    context: z.string().max(4_000),
    files: z.record(pathSchema, z.string()),
    notes: z.string().max(20_000),
  })
  .superRefine((a, ctx) => {
    const paths = Object.keys(a.files);
    if (!paths.length) ctx.addIssue({ code: "custom", message: "Add at least one file", path: ["files"] });
    if (paths.length > MAX_FILES) ctx.addIssue({ code: "custom", message: `At most ${MAX_FILES} files`, path: ["files"] });
    const total = paths.reduce((n, p) => n + bytes(a.files[p]), 0);
    if (total > MAX_TOTAL_BYTES) ctx.addIssue({ code: "custom", message: `At most ${MAX_TOTAL_BYTES / 1000} KB of code in total`, path: ["files"] });
  });

export type WalkthroughArtifact = z.infer<typeof walkthroughArtifactSchema>;

export const totalBytes = (files: Record<string, string>) => Object.values(files).reduce((n, s) => n + bytes(s), 0);

export type Lang = "js" | "python" | "other";

export function langOf(path: string): Lang {
  if (/\.(m|c)?(j|t)sx?$/i.test(path)) return "js";
  if (/\.pyw?$/i.test(path)) return "python";
  return "other";
}

/** The Monaco language id for a path. */
export function editorLanguage(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    mts: "typescript",
    cts: "typescript",
    js: "javascript",
    jsx: "javascript",
    mjs: "javascript",
    cjs: "javascript",
    py: "python",
    json: "json",
    md: "markdown",
    yml: "yaml",
    yaml: "yaml",
    go: "go",
    java: "java",
    rb: "ruby",
    rs: "rust",
    sql: "sql",
    sh: "shell",
    css: "css",
    html: "html",
  };
  return map[ext] ?? "plaintext";
}

const isDoc = (p: string) => /\.(md|txt|rst)$/i.test(p);

/** Code files first (by path), docs last. */
export const sortedPaths = (files: Record<string, string>) =>
  Object.keys(files).sort((a, b) => Number(isDoc(a)) - Number(isDoc(b)) || a.localeCompare(b));

/** Budget for the code in each Claude message; the whole artifact rides along on every turn. */
const DESCRIBE_BUDGET = 28_000;

/** The code with line numbers, trimmed to a budget shared across files so every file shows up. */
export function describeCode(files: Record<string, string>, budget = DESCRIBE_BUDGET): string {
  const paths = sortedPaths(files);
  if (!paths.length) return "(no files)";
  const out: string[] = [];
  let left = budget;
  paths.forEach((p, i) => {
    const share = Math.max(600, Math.floor(left / (paths.length - i)));
    const lines = files[p].split("\n");
    const width = String(lines.length).length;
    const shown: string[] = [];
    let used = 0;
    for (let n = 0; n < lines.length; n++) {
      const row = `${String(n + 1).padStart(width)}  ${lines[n].slice(0, 240)}`;
      if (used + row.length + 1 > share) {
        shown.push(`… (${lines.length - n} more lines)`);
        break;
      }
      shown.push(row);
      used += row.length + 1;
    }
    left -= used;
    out.push(`--- ${p} (${lines.length} lines) ---\n${shown.join("\n")}`);
  });
  return out.join("\n\n");
}

/** A short excerpt of one line, for quoting it aloud. */
export function excerpt(line: string, max = 60): string {
  const t = line.trim().replace(/\s+/g, " ");
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}
