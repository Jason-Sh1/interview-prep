// Code walkthrough rounds (spec 4.5, phase 4): the candidate defends a
// take-home or their own project while the interviewer probes decisions.
// Plugs into the shared round engine (src/lib/rounds).
import type { RoundKindDef, RoundTopic } from "../rounds/kind";
import type { RoundConfig } from "../rounds/types";
import { describeCode, walkthroughArtifactSchema, type WalkthroughArtifact } from "./artifact";
import { describeFindings, gradeWalkthrough, WALK_INFO, WALK_RUBRIC, WALK_WEIGHTS, walkthroughGraderBrief } from "./grade";
import { SAMPLE_BY_ID, SAMPLES } from "./samples";
import { walkthroughScripted } from "./scripted";

export const OWN_TOPIC = "own";

export const WALKTHROUGH_TOPICS: RoundTopic[] = [
  ...SAMPLES.map((s) => ({ id: s.id, title: s.title, summary: s.summary })),
  { id: OWN_TOPIC, title: "Your own code", summary: "Paste a take-home or a project you built and defend it." },
];

export function walkthroughTitle(topicId: string, artifact: unknown): string {
  const sample = SAMPLE_BY_ID.get(topicId);
  if (sample) return sample.title;
  const t = (artifact as { title?: unknown } | null)?.title;
  return typeof t === "string" && t.trim() ? t : "Your own code";
}

export function initialWalkthroughArtifact(topicId: string): WalkthroughArtifact {
  const s = SAMPLE_BY_ID.get(topicId);
  if (s) return { title: s.title, description: s.description, context: s.brief, files: { ...s.files }, notes: "" };
  // "own" rounds are created with the pasted code; this is only a placeholder.
  return { title: "Your own code", description: "", context: "", files: { "README.md": "Paste your code when you set up the round." }, notes: "" };
}

export function describeWalkthrough(_topicId: string, a: WalkthroughArtifact): string {
  const findings = describeFindings(a.files);
  return [
    `Title: ${a.title}`,
    a.description.trim() && `What it does (candidate's words): ${a.description.trim()}`,
    a.context.trim() && `Context (take-home brief or project goal): ${a.context.trim()}`,
    a.notes.trim() && `Candidate's notes:\n${a.notes.trim()}`,
    `Code (${Object.keys(a.files).length} file${Object.keys(a.files).length === 1 ? "" : "s"}, line numbers on the left):\n${describeCode(a.files)}`,
    findings && `Quick static scan (heuristic, for the interviewer; may be wrong):\n${findings}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const PERSONA_STYLE: Record<RoundConfig["persona"], string> = {
  friendly: "Warm and curious, like a supportive staff engineer who wants to see the candidate at their best.",
  neutral: "Professional and even; you mostly listen and probe.",
  terse: "Brief and a little impatient, like a busy staff engineer. Few words.",
};

function systemPrompt(topicId: string, config: RoundConfig, company: { name: string; style: string } | null): string {
  const s = SAMPLE_BY_ID.get(topicId);
  const subject = s
    ? `their take-home, "${s.title}" (${s.language}). The brief they were given: ${s.brief}`
    : "code they wrote themselves (a take-home or a personal project). Their title, description and context come with the code in every message.";
  return `You are a staff engineer running a live ${config.minutes}-minute code walkthrough interview over voice. The candidate is walking you through ${subject}

Every message includes the code as it is now (with line numbers; the candidate may annotate or edit it to point at things) and a quick heuristic static scan of things worth probing.

Your words are spoken aloud by text-to-speech, so reply in one to three short spoken sentences, with no Markdown, lists, symbols or code. Refer to code by file name and line number, and quote at most a few words of it.

How to run the round:
- Open by asking for an overview: what it does, how it's structured, where execution starts. If the overview is thin, ask for the shape once more.
- Then probe decisions, most specific first: a security or correctness concern from the scan or the reference notes, then design choices, then broader questions (why this structure, trade-offs, testing, scaling, deploying and monitoring).
- Ask one question at a time. Ask why, and what they considered instead. When an answer describes what the code does without saying why, or is very short, follow up once, then move on.
- Don't lecture or fix the code for them. If they find a weakness, ask how they'd fix it.
- Keep to the clock. With a few minutes left, ask what they'd improve with more time and whether they have questions for you, then close.
- Never give scores or a hire decision.
- When a message is an event rather than speech, reply only if an interviewer would actually say something. Otherwise reply with exactly <silent>.
- The candidate's speech comes from speech recognition; read it charitably.

Persona: ${PERSONA_STYLE[config.persona]}
Level: ${config.level}.${company ? `\nCompany style: ${company.name}. ${company.style}` : ""}${
    s
      ? `

Reference notes, for you only:
Decisions worth probing: ${s.decisions.map((d) => `${d.title} (${d.why})`).join("; ")}
Known weaknesses: ${s.weaknesses.map((w) => `${w.title}: ${w.detail}`).join(" | ")}
A strong walkthrough: ${s.strong.join(" ")}`
      : ""
  }`;
}

export const walkthroughKind: RoundKindDef<WalkthroughArtifact> = {
  kind: "walkthrough",
  topics: WALKTHROUGH_TOPICS,
  rubric: WALK_RUBRIC,
  rubricInfo: WALK_INFO,
  weights: WALK_WEIGHTS,
  artifactSchema: walkthroughArtifactSchema,
  initialArtifact: initialWalkthroughArtifact,
  describeArtifact: describeWalkthrough,
  systemPrompt,
  scripted: walkthroughScripted,
  grade: gradeWalkthrough,
  graderBrief: walkthroughGraderBrief,
};
