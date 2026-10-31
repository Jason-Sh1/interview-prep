"use client";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { finishRoundAction } from "@/app/rounds/actions";
import { Editor, useDarkMode } from "@/components/CodeEditor";
import { ConversationPanel } from "@/components/rounds/ConversationPanel";
import type { Turn } from "@/lib/rounds/types";
import { editorLanguage, sortedPaths, type WalkthroughArtifact } from "@/lib/walkthrough/artifact";

interface Props {
  roundId: string;
  title: string;
  brief: string;
  description: string;
  entry?: string;
  minutes: number;
  elapsedAtRender: number | null;
  initialTranscript: Turn[];
  initialArtifact: WalkthroughArtifact;
}

const SAVE_DEBOUNCE_MS = 5_000;

/** Files as an indented tree: directories once, then their files. */
function treeRows(paths: string[]) {
  const rows: { key: string; label: string; depth: number; path?: string }[] = [];
  const seen = new Set<string>();
  const ordered = [...paths].sort((a, b) => a.localeCompare(b));
  for (const p of ordered) {
    const parts = p.split("/");
    for (let d = 0; d < parts.length - 1; d++) {
      const dir = parts.slice(0, d + 1).join("/");
      if (!seen.has(dir)) {
        seen.add(dir);
        rows.push({ key: `d:${dir}`, label: `${parts[d]}/`, depth: d });
      }
    }
    rows.push({ key: `f:${p}`, label: parts.at(-1)!, depth: parts.length - 1, path: p });
  }
  return rows;
}

export function WalkthroughRoom(props: Props) {
  const { roundId } = props;
  const router = useRouter();
  const dark = useDarkMode();
  const [files, setFiles] = useState(props.initialArtifact.files);
  const [notes, setNotes] = useState(props.initialArtifact.notes);
  const [active, setActive] = useState(() => (props.entry && props.initialArtifact.files[props.entry] !== undefined ? props.entry : sortedPaths(props.initialArtifact.files)[0]));
  const [started, setStarted] = useState(props.elapsedAtRender !== null);
  const [frozen, setFrozen] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const artifact = useRef<WalkthroughArtifact>(props.initialArtifact);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const save = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return;
    dirty.current = false;
    fetch(`/api/rounds/${roundId}/artifact`, { method: "POST", body: JSON.stringify(artifact.current), keepalive: true })
      .then(async (res) => setSaveError(res.ok ? null : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't save your edits.")))
      .catch(() => setSaveError("Couldn't save your edits; check your connection."));
  }, [roundId]);

  const changed = useCallback(() => {
    if (!started || frozen) return;
    dirty.current = true;
    if (!timer.current) timer.current = setTimeout(save, SAVE_DEBOUNCE_MS);
  }, [save, started, frozen]);

  useEffect(() => {
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [save]);

  const onTimeUp = useCallback(() => {
    save();
    setFrozen(true);
  }, [save]);

  const rows = treeRows(Object.keys(files));
  const readOnly = !started || frozen;

  return (
    <div className="grid flex-1 grid-cols-1 lg:h-[calc(100vh-3.5rem)] lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)]">
      <section className="flex min-h-[75vh] flex-col border-line lg:min-h-0 lg:border-r">
        <div className="border-b border-line px-4 py-2">
          <div className="font-medium">{props.title}</div>
          {(props.description || props.brief) && (
            <details className="text-xs text-muted">
              <summary className="cursor-pointer">{props.description ? "What it does and the brief" : "The brief"}</summary>
              {props.description && <p className="mt-1">{props.description}</p>}
              {props.brief && <p className="mt-1 whitespace-pre-wrap">{props.brief}</p>}
            </details>
          )}
        </div>
        <div className="flex min-h-[50vh] flex-1 flex-col sm:flex-row">
          <nav className="max-h-40 shrink-0 overflow-y-auto border-b border-line py-2 sm:max-h-none sm:w-52 sm:border-b-0 sm:border-r" aria-label="Files">
            <ul>
              {rows.map((r) => (
                <li key={r.key}>
                  {r.path ? (
                    <button
                      type="button"
                      onClick={() => setActive(r.path!)}
                      className={`w-full truncate py-0.5 pr-2 text-left font-mono text-xs ${r.path === active ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-2"}`}
                      style={{ paddingLeft: `${0.75 + r.depth * 0.75}rem` }}
                      title={r.path}
                      aria-current={r.path === active ? "true" : undefined}
                    >
                      {r.label}
                    </button>
                  ) : (
                    <div className="truncate py-0.5 pr-2 font-mono text-xs text-muted/70" style={{ paddingLeft: `${0.75 + r.depth * 0.75}rem` }}>
                      {r.label}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </nav>
          <div className="flex min-h-[320px] flex-1 flex-col">
            <div className="border-b border-line px-3 py-1 font-mono text-xs text-muted">
              {active}
              {readOnly && !frozen && <span className="ml-2 font-sans">(read-only until you start)</span>}
            </div>
            <div className="flex-1">
              <Editor
                path={`walkthrough-${roundId}/${active}`}
                language={editorLanguage(active)}
                value={files[active]}
                onChange={(v) => {
                  const next = { ...files, [active]: v ?? "" };
                  setFiles(next);
                  artifact.current = { ...artifact.current, files: next };
                  changed();
                }}
                theme={dark ? "vs-dark" : "light"}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  tabSize: 2,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                  readOnly,
                }}
              />
            </div>
          </div>
        </div>
        <div className="border-t border-line p-2">
          <label className="label" htmlFor="walk-notes">
            Notes (talking points, things to come back to): the interviewer sees these too
          </label>
          <textarea
            id="walk-notes"
            className="input h-20 font-mono text-xs"
            value={notes}
            readOnly={frozen}
            onChange={(e) => {
              setNotes(e.target.value);
              artifact.current = { ...artifact.current, notes: e.target.value };
              changed();
            }}
          />
          {saveError && <p className="mt-1 text-xs text-bad">{saveError}</p>}
        </div>
      </section>
      <section className="flex min-h-[60vh] flex-col lg:min-h-0">
        <ConversationPanel
          roundId={roundId}
          minutes={props.minutes}
          elapsedAtRender={props.elapsedAtRender}
          initialTranscript={props.initialTranscript}
          getArtifact={() => artifact.current}
          onStarted={() => setStarted(true)}
          onTimeUp={onTimeUp}
          onEnd={async () => {
            if (timer.current) clearTimeout(timer.current);
            await finishRoundAction(roundId, artifact.current);
            router.refresh();
          }}
          lobby={
            <div className="space-y-2 text-sm">
              <h2 className="text-lg font-semibold">Ready when you are</h2>
              <p>
                The clock ({props.minutes} minutes) starts when you press Start. Read through the code first if you like. The interviewer opens by
                asking for an overview, then asks about specific files and lines.
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-muted">
                <li>Use the Mic button to talk, or type. Headphones stop the interviewer hearing itself.</li>
                <li>Open with a one-minute map: what it does, the main pieces, and where execution starts.</li>
                <li>For each decision, say why and what you considered instead. Name weaknesses before you&apos;re asked.</li>
                <li>Once started you can edit the code or add comments to point at things; the interviewer sees your changes.</li>
              </ul>
            </div>
          }
        />
      </section>
    </div>
  );
}
