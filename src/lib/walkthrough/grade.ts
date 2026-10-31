// Rule-based grading for code walkthrough rounds: did the candidate give an
// overview first, explain why (not just what), go into the technical detail,
// own the weaknesses, and talk about testing? Claude refines the wording and
// judgement when a key is set (see rounds/claude.ts), keeping these checks.
import {
  candidateTurns,
  clampScore,
  focusFrom,
  roundBarShift,
  roundHireSignal,
  scoreFromFraction,
  strengthsFrom,
  talkMetrics,
  wordCount,
  weighted,
} from "../rounds/analyze";
import type { GradeContext } from "../rounds/kind";
import type { RoundCheck, RoundMoment, RoundReport, RoundScore, Turn } from "../rounds/types";
import { GENERIC_KINDS, probeLead, type Probe } from "./analysis";
import type { WalkthroughArtifact } from "./artifact";
import { buildProbes, findingsFor, groupsHit } from "./probes";
import { SAMPLE_BY_ID } from "./samples";
import { OVERVIEW_FOLLOW_UP, OVERVIEW_PROMPT, RATIONALE_RE, WRAP_PROMPT } from "./scripted";

export const WALK_RUBRIC = ["overview", "rationale", "depth", "awareness", "quality", "communication"] as const;
export type WalkRubricKey = (typeof WALK_RUBRIC)[number];

export const WALK_INFO: Record<WalkRubricKey, { label: string; help: string }> = {
  overview: { label: "Overview and clarity", help: "Opened with what the code does, how it's structured and where it starts, before the details." },
  rationale: { label: "Decision rationale", help: "Explained why each choice was made and what the alternatives were, not just what the code does." },
  depth: { label: "Technical depth", help: "Answered the probes with specifics: complexity, failure modes, concurrency, data handling." },
  awareness: { label: "Self-awareness", help: "Named the weaknesses and shortcuts honestly and knew how to fix them." },
  quality: { label: "Testing and quality", help: "Talked concretely about how it's tested or would be: cases, edge cases, mocks, CI." },
  communication: { label: "Communication", help: "Clear, structured answers of a sensible length; pointed at the code; took questions well." },
};

export const WALK_WEIGHTS: Record<WalkRubricKey, number> = {
  overview: 0.8,
  rationale: 1.5,
  depth: 1.3,
  awareness: 1.2,
  quality: 0.9,
  communication: 0.8,
};

const DRILLS: Record<WalkRubricKey, { title: string; drill: string }> = {
  overview: {
    title: "Lead with a 60-second map",
    drill: "Before any walkthrough, write three lines: what it does, the main pieces and how they connect, and where execution starts. Say them out loud in under a minute.",
  },
  rationale: {
    title: "Say 'because' and 'instead of'",
    drill: "For the five biggest decisions in your project, write 'I chose X instead of Y because Z, and the cost is W.' Practice saying each one.",
  },
  depth: {
    title: "Know your failure modes",
    drill: "For each external call or shared piece of state in your code, prepare one sentence on what happens when it fails or two requests hit it at once, and one on the complexity of your hottest loop.",
  },
  awareness: {
    title: "Bring your own critique",
    drill: "List the three weakest parts of your code and how you'd fix each. Raise one yourself early in the next walkthrough instead of waiting to be caught.",
  },
  quality: {
    title: "Have a testing story",
    drill: "Write down the five tests you'd add first (one happy path, two edge cases, two failures) and how you'd fake the clock, network or database for them.",
  },
  communication: {
    title: "Answer in two to four sentences, then point",
    drill: "Practice answering each probe with the decision, the reason and the trade-off, then point at the line in the code. Stop and check in instead of monologuing.",
  },
};

const STRUCTURE = [
  ["entry point", "entry", "main", "starts", "start", "index", "cli", "server"],
  ["file", "files", "module", "modules", "folder", "package", "layer", "layers"],
  ["function", "functions", "class", "classes", "handler", "handlers", "method", "component", "route", "routes"],
  ["request", "flow", "flows", "calls", "pipeline", "loop", "step", "steps", "then"],
  ["store", "storage", "database", "state", "data", "memory", "map"],
];
const TRADEOFF_RE = /\b(trade[- ]?offs?|instead of|rather than|versus|vs\.?|downside|the cost (is|was)|at the expense of|in exchange|on the other hand|pros and cons)\b/gi;
const WEAKNESS_RE =
  /\b(weakness(es)?|limitation(s)?|not ideal|should have|shouldn'?t have|would change|i'?d change|i would change|mistake|shortcut|cut (a )?corners?|naive|tech(nical)? debt|doesn'?t handle|isn'?t handled|missing|known issue|bug|problem with|isn'?t great|wasn'?t great|if i had more time|with more time|next time|i'?d refactor|would refactor|fragile|hacky|regret|could be better|i'?d fix|would fix|ran out of time)\b/gi;
const TESTING = [
  ["unit test", "unit tests", "test", "tests", "testing", "tested"],
  ["edge case", "edge cases", "boundary", "failure case", "error case", "corner case"],
  ["mock", "mocks", "stub", "stubs", "fake", "fakes", "fixture", "fixtures", "fake timers"],
  ["integration", "end to end", "e2e", "contract test"],
  ["ci", "coverage", "lint", "linter", "type check", "typecheck", "types"],
];
const TECH = [
  ["o(n", "complexity", "quadratic", "linear", "big o", "log n"],
  ["memory", "cpu", "latency", "throughput", "allocation"],
  ["race", "lock", "mutex", "atomic", "concurrent", "concurrency", "thread", "event loop"],
  ["transaction", "idempotent", "idempotency", "retry", "retries", "timeout", "backoff"],
  ["index", "hash", "heap", "cache", "stream", "streaming", "batch"],
  ["injection", "validate", "validation", "sanitize", "escape", "auth", "secret"],
  ["exception", "error handling", "propagate", "status code", "exit code"],
];
const IMPROVE_RE = /\b(improve|change|refactor|add|replace|rewrite|fix|would|i'?d)\b/i;

export interface ProbeResult {
  id: string;
  title: string;
  question: string;
  file?: string;
  line?: number;
  t: number;
  addressed: boolean;
  followedUp: boolean;
  rationale: boolean;
  words: number;
}

/** The answer to an interviewer turn: candidate turns until the next probe, overview or wrap prompt. */
function segments(turns: Turn[], probes: Probe[]) {
  // The scripted interviewer asks the probes word for word. Claude words its own
  // questions, so then every interviewer question after the opening counts as a probe.
  const scripted = turns.some((t) => t.speaker === "interviewer" && probes.some((x) => t.text.includes(x.question)));
  let opened = false;
  const markers = (t: Turn, i: number) => {
    if (t.speaker !== "interviewer") return null;
    if (t.text.includes(WRAP_PROMPT)) return { kind: "wrap" as const };
    if (t.text.includes(OVERVIEW_PROMPT)) return { kind: "overview" as const };
    if (!scripted) {
      const first = !opened;
      opened = true;
      if (first) return { kind: "overview" as const };
      if (!/\?/.test(t.text)) return null;
      const question = t.text.length > 160 ? `${t.text.slice(0, 159).trimEnd()}…` : t.text;
      return { kind: "probe" as const, probe: { id: `q:${i}`, kind: "structure", title: "Interviewer question", question, keywords: TECH, rank: 0 } satisfies Probe };
    }
    const p = probes.find((x) => t.text.includes(x.question));
    return p ? { kind: "probe" as const, probe: p } : null;
  };
  const out: { kind: "overview" | "probe" | "wrap"; probe?: Probe; t: number; answers: Turn[]; followedUp: boolean }[] = [];
  for (const [i, t] of turns.entries()) {
    const m = markers(t, i);
    // A re-asked probe (after "what do you mean?") continues the same answer.
    if (m?.kind === "probe" && out.at(-1)?.probe?.id === m.probe.id) continue;
    if (m) {
      out.push({ ...m, t: t.t, answers: [], followedUp: false });
      continue;
    }
    const cur = out.at(-1);
    if (!cur) continue;
    if (t.speaker === "candidate") cur.answers.push(t);
    else if (cur.answers.length && (t.text.includes(OVERVIEW_FOLLOW_UP) || /\?\s*$/.test(t.text))) cur.followedUp = true;
  }
  return out;
}

export function gradeWalkthrough(ctx: GradeContext<WalkthroughArtifact>): RoundReport {
  const sample = SAMPLE_BY_ID.get(ctx.topicId);
  const turns = ctx.transcript;
  const mine = candidateTurns(turns);
  const said = mine.map((t) => t.text).join(" \n");
  const talk = talkMetrics(turns);
  const probes = buildProbes(ctx.topicId, ctx.artifact);
  const segs = segments(turns, probes);

  // Overview: what came before the first probe (or the first answers if no prompt was found).
  const firstProbeT = segs.find((s) => s.kind === "probe")?.t ?? Infinity;
  const overviewTurns = segs.find((s) => s.kind === "overview")?.answers ?? mine.filter((t) => t.t < firstProbeT).slice(0, 2);
  const overviewText = overviewTurns.map((t) => t.text).join(" ");
  const overviewWords = wordCount(overviewText);
  const structureHits = groupsHit(overviewText, STRUCTURE).length;
  const overviewOk = overviewWords >= 40 && structureHits >= 2;

  const results: ProbeResult[] = [];
  for (const s of segs) {
    if (s.kind !== "probe" || !s.probe || results.some((r) => r.id === s.probe!.id)) continue;
    const text = s.answers.map((t) => t.text).join(" ");
    const words = wordCount(text);
    const hits = groupsHit(text, s.probe.keywords).length;
    const need = s.probe.id.startsWith("q:") ? 1 : s.probe.keywords.length >= 3 ? 2 : 1;
    results.push({
      id: s.probe.id,
      title: s.probe.title,
      question: s.probe.question,
      file: s.probe.file,
      line: s.probe.line,
      t: s.t,
      addressed: words >= 15 && (hits >= need || (hits >= 1 && words >= 60)),
      followedUp: s.followedUp,
      rationale: RATIONALE_RE.test(text),
      words,
    });
  }
  const askedIds = new Set(results.map((r) => r.id));
  const answered = results.filter((r) => r.words > 0);
  const addressedFrac = results.length ? results.filter((r) => r.addressed).length / results.length : 0;
  const rationaleFrac = answered.length ? answered.filter((r) => r.rationale).length / answered.length : RATIONALE_RE.test(said) ? 0.3 : 0;
  const tradeoffs = (said.match(TRADEOFF_RE) ?? []).length;
  const weaknessAcks = (said.match(WEAKNESS_RE) ?? []).length;
  const raised = sample ? sample.weaknesses.filter((w) => groupsHit(said, w.keywords).length >= Math.min(2, w.keywords.length)).map((w) => w.title) : [];
  const testHits = groupsHit(said, TESTING).length;
  const techHits = groupsHit(said, TECH).length;
  const wrapSeg = segs.find((s) => s.kind === "wrap");
  const improveSaid = (wrapSeg?.answers ?? mine.slice(-2)).some((t) => IMPROVE_RE.test(t.text) && wordCount(t.text) >= 8) || results.some((r) => r.id === "generic:more-time" && r.addressed);
  const askedInterviewer = talk.questions > 0 || (wrapSeg?.answers ?? []).some((t) => /\?/.test(t.text));

  const rubric: Record<WalkRubricKey, RoundScore> = {
    overview: {
      score: clampScore(1 + (overviewWords >= 40 ? 1 : overviewWords >= 15 ? 0.5 : 0) + Math.min(2, structureHits * 0.5)),
      evidence: overviewWords
        ? `Your overview ran ${overviewWords} words and covered ${structureHits} of ${STRUCTURE.length} structural points (entry point, files, main pieces, flow, data).`
        : "No overview before the specific questions.",
    },
    rationale: {
      score: clampScore(1 + rationaleFrac * 2.5 + (tradeoffs >= 2 ? 0.5 : 0)),
      evidence: answered.length
        ? `Gave a reason in ${answered.filter((r) => r.rationale).length} of ${answered.length} answers; named trade-offs or alternatives ${tradeoffs} time${tradeoffs === 1 ? "" : "s"}.`
        : "No probe was answered, so no decisions were explained.",
    },
    depth: {
      score: clampScore(scoreFromFraction(addressedFrac, [0.3, 0.55, 0.8]) + (techHits >= 4 ? 0.5 : 0) - (results.length && techHits === 0 ? 0.5 : 0)),
      evidence: results.length
        ? `Addressed ${results.filter((r) => r.addressed).length} of ${results.length} probes with specifics; touched ${techHits} of ${TECH.length} technical themes (complexity, failure, concurrency, data, security).`
        : "The round ended before any probe.",
    },
    awareness: {
      score: sample
        ? clampScore(1 + Math.min(1.5, weaknessAcks * 0.5) + Math.min(1.5, raised.length * 0.75))
        : weaknessAcks >= 4 ? 4 : weaknessAcks >= 2 ? 3 : weaknessAcks >= 1 ? 2 : 1,
      evidence: `Acknowledged weaknesses or shortcuts ${weaknessAcks} time${weaknessAcks === 1 ? "" : "s"}${sample ? `; raised ${raised.length} of ${sample.weaknesses.length} known weaknesses${raised.length ? ` (${raised.join("; ").toLowerCase()})` : ""}` : ""}.`,
    },
    quality: {
      score: testHits >= 4 ? 4 : testHits === 3 ? 3 : testHits >= 1 ? 2 : 1,
      evidence: testHits ? `Covered ${testHits} of ${TESTING.length} testing themes (tests, edge cases, mocks, integration, CI).` : "Didn't talk about testing.",
    },
    communication: {
      score: clampScore(
        1 +
          (talk.wordsPerTurn >= 25 && talk.wordsPerTurn <= 220 ? 1 : talk.wordsPerTurn >= 12 ? 0.5 : 0) +
          (talk.fillersPer100 < 3 ? 1 : talk.fillersPer100 < 6 ? 0.5 : 0) +
          (talk.share >= 0.45 ? 1 : talk.share >= 0.3 ? 0.5 : 0) -
          (results.filter((r) => r.followedUp).length > Math.max(2, results.length / 2) ? 0.5 : 0),
      ),
      evidence: `About ${talk.wordsPerTurn} words per answer, ${talk.fillersPer100} filler words per 100, and ${Math.round(talk.share * 100)}% of the talking.`,
    },
  };
  if (!mine.length) for (const k of WALK_RUBRIC) rubric[k] = { score: 1, evidence: "Nothing was said in this round." };

  const overall = weighted(rubric, WALK_WEIGHTS);
  const cap = results.length >= 3 && addressedFrac < 0.3 ? "no" : undefined;
  const signal = roundHireSignal(overall, roundBarShift(ctx.config.company, ctx.config.level), cap);

  const checks: RoundCheck[] = [
    { label: "Gave an overview first", ok: overviewOk, detail: `${overviewWords} words` },
    { label: "Explained trade-offs", ok: tradeoffs >= 2, detail: `${tradeoffs} mentioned` },
    { label: "Gave reasons, not just descriptions", ok: rationaleFrac >= 0.6, detail: `${Math.round(rationaleFrac * 100)}% of answers` },
    { label: "Acknowledged weaknesses", ok: weaknessAcks >= 2 || raised.length >= 2 },
    ...(sample ? [{ label: "Raised the known weaknesses", ok: raised.length >= 2, detail: `${raised.length} of ${sample.weaknesses.length}` }] : []),
    { label: "Discussed testing", ok: testHits >= 2 },
    { label: "Addressed most probes", ok: results.length > 0 && addressedFrac >= 0.6, detail: `${results.filter((r) => r.addressed).length} of ${results.length}` },
    { label: "Said what you'd improve", ok: improveSaid },
    { label: "Asked the interviewer a question", ok: askedInterviewer },
  ];

  const moments: RoundMoment[] = [];
  if (overviewTurns[0]) moments.push({ t: overviewTurns[0].t, tone: overviewOk ? "good" : "warn", text: overviewOk ? "Clear overview of the structure." : "The overview was thin." });
  for (const r of results) {
    moments.push({ t: r.t, tone: "info", text: `Probe: ${r.title.toLowerCase()}${r.file ? ` (${r.file}${r.line ? `:${r.line}` : ""})` : ""}.` });
    if (r.followedUp) moments.push({ t: r.t + 1, tone: "warn", text: "Interviewer followed up: the first answer was short or gave no reason." });
  }
  const firstAck = mine.find((t) => new RegExp(WEAKNESS_RE.source, "i").test(t.text));
  if (firstAck) moments.push({ t: firstAck.t, tone: "good", text: "Owned a weakness." });
  moments.sort((a, b) => a.t - b.t);

  const reasons = [
    rubric.rationale.score >= 3 ? "Explained the reasons behind decisions, with alternatives." : "Described what the code does more than why it was built that way.",
    rubric.depth.score >= 3 ? "Answered probes with technical specifics." : "Answers to the probes stayed general.",
    rubric.awareness.score >= 3 ? "Was candid about weaknesses and how to fix them." : "Didn't volunteer the code's weak spots.",
  ];
  const worst = [...WALK_RUBRIC].sort((a, b) => rubric[a].score - rubric[b].score || WALK_WEIGHTS[b] - WALK_WEIGHTS[a])[0];
  const best = [...WALK_RUBRIC].sort((a, b) => rubric[b].score - rubric[a].score || WALK_WEIGHTS[b] - WALK_WEIGHTS[a])[0];

  const unasked = probes
    .filter((p) => !askedIds.has(p.id) && !(GENERIC_KINDS as readonly string[]).includes(p.kind))
    .slice(0, 8)
    .map((p) => ({ id: p.id, title: p.title, question: p.question, file: p.file, line: p.line }));

  return {
    generator: "heuristic",
    summary: !mine.length
      ? "The round ended before you said anything, so there's nothing to grade yet."
      : rubric[best].score <= 2
        ? `There wasn't enough in this round to judge the walkthrough yet. Start with ${WALK_INFO[worst].label.toLowerCase()}, and use the whole time next round.`
        : rubric[worst].score >= 4
          ? "Every part of the rubric was strong."
          : `Strongest: ${WALK_INFO[best].label.toLowerCase()}. Biggest gap: ${WALK_INFO[worst].label.toLowerCase()}.`,
    rubric,
    overall,
    hire: { signal, reasons },
    strengths: strengthsFrom(rubric, WALK_INFO),
    focus: focusFrom(rubric, WALK_WEIGHTS, DRILLS),
    checks,
    moments,
    extra: { probes: results, unasked, raised },
  };
}

/** Reference material for the Claude grader: the sample's notes, or how to judge "own" code. */
export function walkthroughGraderBrief(topicId: string): string {
  const s = SAMPLE_BY_ID.get(topicId);
  if (!s) {
    return `The candidate brought their own code; their description and context are with the code, along with static-analysis findings worth probing.
A strong walkthrough: opens with a clear map (what it does, main pieces, entry point); explains each decision with a reason and an alternative; answers probes with specifics (complexity, failure handling, concurrency, data, security); names weaknesses before being caught and says how to fix them; has a concrete testing story; says what they'd change with more time.
Judge the explanations, not the code: well-defended imperfect code beats perfect code explained vaguely.`;
  }
  return `Take-home brief: ${s.brief}
Decisions worth defending:
${s.decisions.map((d) => `- ${d.title}: ${d.why}`).join("\n")}
Known weaknesses (credit candidates who raise these themselves):
${s.weaknesses.map((w) => `- ${w.title}: ${w.detail}`).join("\n")}
What a strong walkthrough mentions:
${s.strong.map((x) => `- ${x}`).join("\n")}`;
}

/** The static-analysis findings as text, for the Claude interviewer and grader. */
export function describeFindings(files: Record<string, string>): string {
  const f = findingsFor(files);
  if (!f.length) return "";
  return f.map((x) => `- ${x.title}: ${probeLead(x)}${x.question}`).join("\n");
}
