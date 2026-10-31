// The ordered list of questions for one walkthrough: a sample's curated probes
// and the static-analysis findings (most specific first), then the generic
// questions every walkthrough can use. Pure.
import { analyzeFiles, genericProbes, hasTests, KIND_TITLE, type Finding, type Probe } from "./analysis";
import type { WalkthroughArtifact } from "./artifact";
import { lineOf, SAMPLE_BY_ID } from "./samples";
import { excerpt } from "./artifact";

/** How many code-specific probes come before the first generic one. */
const SPECIFIC_FIRST = 6;

const norm = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9+#./%$ -]/g, " ").replace(/\s+/g, " ")} `;

/** Indexes of the keyword groups the text touches (both sides normalized the same way). */
export function groupsHit(text: string, groups: string[][]): number[] {
  const t = norm(text);
  return groups.flatMap((g, i) =>
    g.some((p) => {
      const k = norm(p).trim();
      return k.length > 0 && (t.includes(` ${k} `) || t.includes(` ${k}s `) || (k.length >= 5 && t.includes(` ${k}`)));
    })
      ? [i]
      : [],
  );
}

/** The sample's curated probes, located in the current files. */
function sampleProbes(topicId: string, files: Record<string, string>): Probe[] {
  const sample = SAMPLE_BY_ID.get(topicId);
  if (!sample) return [];
  return sample.probes.map((p, i) => {
    const line = lineOf(files[p.file], p.find);
    return {
      id: `sample:${i}`,
      kind: "sample",
      title: KIND_TITLE.sample,
      file: p.file,
      line,
      snippet: line ? excerpt(files[p.file].split("\n")[line - 1]) : undefined,
      question: p.question,
      keywords: p.keywords,
      rank: 90,
    };
  });
}

/** The static-analysis findings for the files (used for "own" rounds' grader brief too). */
export const findingsFor = (files: Record<string, string>): Finding[] => analyzeFiles(files);

/** Every probe for a round, in the order the scripted interviewer asks them. */
export function buildProbes(topicId: string, artifact: Pick<WalkthroughArtifact, "files">): Probe[] {
  const curated = sampleProbes(topicId, artifact.files);
  // Drop findings a curated probe already covers (same file, within a few lines).
  const findings = findingsFor(artifact.files).filter(
    (f) => !curated.some((c) => c.file === f.file && c.line !== undefined && f.line !== undefined && Math.abs(c.line - f.line) <= 4),
  );
  const specific = [...curated, ...findings].sort((a, b) => b.rank - a.rank);
  const generic = genericProbes(hasTests(artifact.files)).filter((g) => !(g.kind === "testing" && findings.some((f) => f.kind === "no-tests")));
  return [...specific.slice(0, SPECIFIC_FIRST), ...generic.slice(0, 2), ...specific.slice(SPECIFIC_FIRST), ...generic.slice(2)];
}
