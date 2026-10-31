"use client";
import { useState, useTransition } from "react";
import { MAX_FILES, MAX_TOTAL_BYTES, pathSchema } from "@/lib/walkthrough/artifact";
import { startOwnWalkthroughAction } from "./actions";

interface FileRow {
  key: number;
  path: string;
  content: string;
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
const kb = (n: number) => `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)} KB`;

/** The bring-your-own-code setup: title, description, context, and pasted files. */
export function OwnCodeForm({ companies, defaultCompany }: { companies: { id: string; name: string }[]; defaultCompany: string }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [context, setContext] = useState("");
  const [files, setFiles] = useState<FileRow[]>([{ key: 0, path: "", content: "" }]);
  const [minutes, setMinutes] = useState("30");
  const [persona, setPersona] = useState("neutral");
  const [company, setCompany] = useState(defaultCompany);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const total = files.reduce((n, f) => n + bytes(f.content), 0);
  const used = files.filter((f) => f.path.trim() || f.content.trim());
  const pathErrors = new Map(
    files.map((f) => {
      if (!f.path.trim() && !f.content.trim()) return [f.key, null];
      const r = pathSchema.safeParse(f.path.trim().replace(/\\/g, "/").replace(/^\.?\//, ""));
      return [f.key, r.success ? null : r.error.issues[0]?.message ?? "Check the path"];
    }),
  );
  const dupes = new Set(used.map((f) => f.path.trim()).filter((p, i, all) => p && all.indexOf(p) !== i));
  const problem =
    !title.trim()
      ? "Give it a title."
      : !used.length
        ? "Paste at least one file."
        : used.length > MAX_FILES
          ? `At most ${MAX_FILES} files.`
          : total > MAX_TOTAL_BYTES
            ? `That's ${kb(total)}; the limit is ${kb(MAX_TOTAL_BYTES)}. Trim to the parts you want to discuss.`
            : dupes.size
              ? `Two files are called ${[...dupes][0]}.`
              : [...pathErrors.values()].find(Boolean) ?? (used.some((f) => !f.content.trim()) ? "One of the files is empty." : null);

  const update = (key: number, patch: Partial<FileRow>) => setFiles((fs) => fs.map((f) => (f.key === key ? { ...f, ...patch } : f)));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (problem) return setError(problem);
    setError(null);
    startTransition(async () => {
      const res = await startOwnWalkthroughAction({
        minutes: Number(minutes) as 20 | 30 | 45 | 60,
        persona: persona as "friendly" | "neutral" | "terse",
        company,
        title,
        description,
        context,
        files: used.map((f) => ({ path: f.path, content: f.content })),
      });
      // On success the action redirects; anything returned is an error.
      if (res?.error) setError(res.error);
    });
  }

  return (
    <form onSubmit={submit} className="card mt-3 space-y-3 p-4">
      <div>
        <label className="label" htmlFor="own-title">
          Title
        </label>
        <input id="own-title" className="input" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} placeholder="Payments reconciliation service" />
      </div>
      <div>
        <label className="label" htmlFor="own-desc">
          What it does
        </label>
        <textarea
          id="own-desc"
          className="input h-16"
          value={description}
          maxLength={2000}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Two or three sentences, as you'd open the walkthrough."
        />
      </div>
      <div>
        <label className="label" htmlFor="own-context">
          Context: the take-home brief or the project&apos;s goal
        </label>
        <textarea
          id="own-context"
          className="input h-20"
          value={context}
          maxLength={4000}
          onChange={(e) => setContext(e.target.value)}
          placeholder="Paste the take-home prompt, or say who it was for and what constraints you had."
        />
      </div>

      <div className="space-y-3">
        {files.map((f, i) => (
          <div key={f.key} className="rounded-md border border-line p-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                className="input flex-1 font-mono text-xs"
                value={f.path}
                onChange={(e) => update(f.key, { path: e.target.value })}
                placeholder={i === 0 ? "src/server.ts" : "path/to/file.py"}
                aria-label={`File ${i + 1} path`}
              />
              <span className="text-xs text-muted">{kb(bytes(f.content))}</span>
              {files.length > 1 && (
                <button type="button" className="btn-secondary text-xs" onClick={() => setFiles((fs) => fs.filter((x) => x.key !== f.key))}>
                  Remove
                </button>
              )}
            </div>
            {pathErrors.get(f.key) && <p className="mt-1 text-xs text-bad">{pathErrors.get(f.key)}</p>}
            <textarea
              className="input mt-2 h-40 font-mono text-xs"
              value={f.content}
              onChange={(e) => update(f.key, { content: e.target.value })}
              placeholder="Paste the file's contents"
              aria-label={`File ${i + 1} contents`}
              spellCheck={false}
            />
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <button
            type="button"
            className="btn-secondary"
            disabled={files.length >= MAX_FILES}
            onClick={() => setFiles((fs) => [...fs, { key: Math.max(...fs.map((x) => x.key)) + 1, path: "", content: "" }])}
          >
            Add a file
          </button>
          <span className={`text-xs ${total > MAX_TOTAL_BYTES ? "text-bad" : "text-muted"}`}>
            {used.length} of {MAX_FILES} files · {kb(total)} of {kb(MAX_TOTAL_BYTES)}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <select className="input w-auto" value={minutes} onChange={(e) => setMinutes(e.target.value)} aria-label="Length">
          {[20, 30, 45].map((m) => (
            <option key={m} value={m}>
              {m} minutes
            </option>
          ))}
        </select>
        <select className="input w-auto" value={persona} onChange={(e) => setPersona(e.target.value)} aria-label="Interviewer style">
          <option value="friendly">Friendly</option>
          <option value="neutral">Neutral</option>
          <option value="terse">Terse</option>
        </select>
        <select className="input w-auto" value={company} onChange={(e) => setCompany(e.target.value)} aria-label="Company style">
          <option value="">Any company</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button className="btn-primary" disabled={pending}>
          {pending ? "Starting…" : "Start with my code"}
        </button>
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}
    </form>
  );
}
