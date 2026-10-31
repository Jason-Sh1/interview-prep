import { Tag } from "@/components/badges";
import { sortedPaths, type WalkthroughArtifact } from "@/lib/walkthrough/artifact";
import { SAMPLE_BY_ID } from "@/lib/walkthrough/samples";

interface Extra {
  probes?: { id: string; title: string; question: string; file?: string; line?: number; addressed: boolean; followedUp: boolean; rationale: boolean; words: number }[];
  unasked?: { id: string; title: string; question: string; file?: string; line?: number }[];
  raised?: string[];
}

const where = (p: { file?: string; line?: number }) => (p.file ? `${p.file}${p.line ? `:${p.line}` : ""}` : null);

/** The walkthrough part of the report: each probe and how it went, the reference notes, and the final code. */
export function WalkthroughReportSection({ topicId, artifact, extra }: { topicId: string; artifact: WalkthroughArtifact; extra?: Record<string, unknown> }) {
  const sample = SAMPLE_BY_ID.get(topicId);
  const x = (extra ?? {}) as Extra;
  const raised = new Set(x.raised ?? []);
  return (
    <>
      {x.probes && (
        <>
          <h2 className="mt-8 text-lg font-semibold">The probes</h2>
          {x.probes.length ? (
            <ul className="mt-2 space-y-2">
              {x.probes.map((p) => (
                <li key={p.id} className="card p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{p.title}</span>
                    {where(p) && <span className="font-mono text-xs text-muted">{where(p)}</span>}
                    <Tag tone={p.addressed ? "good" : p.words ? "warn" : "bad"}>{p.addressed ? "Addressed" : p.words ? "Partly addressed" : "Not answered"}</Tag>
                    {p.rationale && <Tag>Gave a reason</Tag>}
                    {p.followedUp && <Tag tone="warn">Needed a follow-up</Tag>}
                  </div>
                  <p className="mt-1 text-muted">{p.question}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted">The round ended before the interviewer got to specific questions.</p>
          )}
        </>
      )}

      {x.unasked && x.unasked.length > 0 && (
        <>
          <h2 className="mt-8 text-lg font-semibold">Also worth preparing</h2>
          <p className="mt-1 text-sm text-muted">Questions about this code the interviewer didn&apos;t get to.</p>
          <ul className="mt-2 space-y-1 text-sm">
            {x.unasked.map((p) => (
              <li key={p.id}>
                <span className="font-medium">{p.title}</span>
                {where(p) && <span className="font-mono text-xs text-muted"> {where(p)}</span>}
                <span className="text-muted">: {p.question}</span>
              </li>
            ))}
          </ul>
        </>
      )}

      {sample && (
        <>
          <h2 className="mt-8 text-lg font-semibold">Reference notes</h2>
          <div className="card mt-2 space-y-3 p-4 text-sm">
            <div>
              <div className="font-medium">Decisions worth defending</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
                {sample.decisions.map((d) => (
                  <li key={d.title}>
                    <span className="text-ink">{d.title}.</span> {d.why}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-medium">Known weaknesses</div>
              <ul className="mt-1 space-y-1">
                {sample.weaknesses.map((w) => (
                  <li key={w.title}>
                    <span className="flex flex-wrap items-center gap-2">
                      <span>{w.title}</span>
                      {x.raised && <Tag tone={raised.has(w.title) ? "good" : "neutral"}>{raised.has(w.title) ? "You raised it" : "Not raised"}</Tag>}
                    </span>
                    <span className="text-muted">{w.detail}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <div className="font-medium">What a strong walkthrough mentions</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted">
                {sample.strong.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}

      <details className="mt-8">
        <summary className="cursor-pointer text-lg font-semibold">The code ({Object.keys(artifact.files).length} files, as it was at the end)</summary>
        {artifact.notes.trim() && <pre className="card mt-2 whitespace-pre-wrap p-3 font-mono text-xs">{artifact.notes}</pre>}
        {sortedPaths(artifact.files).map((p) => (
          <div key={p} className="mt-3">
            <div className="font-mono text-xs text-muted">{p}</div>
            <pre className="card mt-1 max-h-96 overflow-auto p-3 font-mono text-xs">{artifact.files[p]}</pre>
          </div>
        ))}
      </details>
    </>
  );
}
