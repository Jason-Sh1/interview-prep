// The no-key walkthrough interviewer: asks for an overview, then works through
// the probes (most specific first, pointing at the file and line), follows up
// once when an answer is thin, keeps to the clock, and wraps up by asking what
// they'd improve and whether they have questions. Pure and deterministic.
import { pick, wordCount } from "../rounds/analyze";
import type { ScriptContext, ScriptReply } from "../rounds/kind";
import { ROUND_SILENT, type RoundConfig } from "../rounds/types";
import { probeLead, type Probe } from "./analysis";
import type { WalkthroughArtifact } from "./artifact";
import { buildProbes } from "./probes";
import { SAMPLE_BY_ID } from "./samples";

export const WALK_PHASES = ["overview", "probes", "wrap", "closed"] as const;
export type WalkPhase = (typeof WALK_PHASES)[number];

/** A probe as kept in the script state. */
export type StoredProbe = Pick<Probe, "id" | "kind" | "title" | "file" | "line" | "snippet" | "question">;

export interface WalkScriptState {
  phase: WalkPhase;
  probes: StoredProbe[];
  /** Index of the next probe to ask. */
  next: number;
  current: string | null;
  followedUp: boolean;
  asked: string[];
  followUps: string[];
  turns: number;
}

export const INITIAL_WALK_STATE: WalkScriptState = { phase: "overview", probes: [], next: 0, current: null, followedUp: false, asked: [], followUps: [], turns: 0 };

/** Share of the round after which no new probe starts; the rest is the wrap-up. */
export const WRAP_AT = 0.85;
/** Answers shorter than this always get a follow-up. */
export const THIN_WORDS = 15;
export const OVERVIEW_WORDS = 40;

/** Words that show a reason was given, not just a description. */
export const RATIONALE_RE =
  /\b(because|since|so that|trade[- ]?offs?|instead|rather than|the reason|reasoning|chose|decided|picked|opted|alternative|alternatively|downside|upside|the cost|at the expense|in exchange|versus|vs\.?|otherwise|which means|that way|benefit|drawback|cheaper|simpler|safer)\b/i;

export const OVERVIEW_PROMPT = "Start with an overview: what does it do, how is it structured, and where does execution start?";
export const OVERVIEW_FOLLOW_UP = "Give me a bit more of the shape. What are the main pieces, and how does a request or a run flow through them?";
export const WRAP_PROMPT = "We're nearly out of time. Looking back, what would you improve first if you had more time? And do you have any questions for me?";
export const CLOSING = "Thanks for walking me through it. That's time; press End and you'll get a written report on the round.";

const ACKS: Record<RoundConfig["persona"], string[]> = {
  friendly: ["Thanks, that's helpful.", "Nice, that makes sense.", "Great.", "Okay, I follow."],
  neutral: ["Okay.", "Got it.", "Alright.", "Understood."],
  terse: ["Mm.", "Okay.", "Fine.", "Noted."],
};

const FOLLOW_UPS_SHORT = ["Can you say more? Why did you do it that way?", "Go a little deeper on that. What was the thinking behind it?"];
const FOLLOW_UPS_WHY = ["What was the reasoning there? What did you consider instead?", "Why that approach rather than an alternative?", "What's the trade-off there, and why was it worth it?"];
const CLARIFY_RE = /\b(what do you mean|which (line|file|part|one)|can you (repeat|rephrase|clarify)|say that again|not sure what you('re| are) asking|could you repeat|sorry\??$)/i;

export const isThin = (text: string) => wordCount(text) < THIN_WORDS || !RATIONALE_RE.test(text);
const asksQuestion = (s: string) => /\?/.test(s) || /\b(question for you|i'?d like to ask|curious (about|whether|if)|can i ask)\b/i.test(s);

export const spoken = (p: StoredProbe) => `${probeLead(p)}${p.question}`;

const store = (p: Probe): StoredProbe => ({ id: p.id, kind: p.kind, title: p.title, file: p.file, line: p.line, snippet: p.snippet, question: p.question });

export function walkthroughScripted(ctx: ScriptContext<WalkthroughArtifact>): ScriptReply {
  const s: WalkScriptState = { ...INITIAL_WALK_STATE, ...(ctx.state as Partial<WalkScriptState>) };
  s.asked = [...s.asked];
  s.followUps = [...s.followUps];
  if (!s.probes.length) s.probes = buildProbes(ctx.topicId, ctx.artifact).map(store);
  s.turns++;
  const persona = ctx.config.persona;
  const ack = () => pick(ACKS[persona], s.turns);
  const done = (text: string): ScriptReply => ({ text, state: s as unknown as Record<string, unknown> });
  const total = ctx.elapsedMs + ctx.remainingMs;
  const frac = total ? ctx.elapsedMs / total : 0;
  const input = ctx.input;
  const current = () => s.probes.find((p) => p.id === s.current);

  const wrap = (lead = ""): ScriptReply => {
    s.phase = "wrap";
    s.current = null;
    return done(`${lead}${WRAP_PROMPT}`);
  };
  const askNext = (lead: string): ScriptReply => {
    if (frac >= WRAP_AT || s.next >= s.probes.length) return wrap(lead);
    const p = s.probes[s.next++];
    s.phase = "probes";
    s.current = p.id;
    s.followedUp = false;
    s.asked.push(p.id);
    return done(`${lead}${spoken(p)}`);
  };

  if (input.kind === "start") {
    const sample = SAMPLE_BY_ID.get(ctx.topicId);
    const hello = persona === "terse" ? "Hi." : persona === "friendly" ? "Hi, thanks for joining! This is a code walkthrough." : "Hi. This is a code walkthrough.";
    const what = sample ? `We'll go through your take-home, the ${sample.title.toLowerCase()}.` : `You're walking me through ${ctx.artifact.title}.`;
    return done(`${hello} ${what} I'll ask about the decisions you made, and you can point at the code in the editor as we go. ${OVERVIEW_PROMPT}`);
  }
  if (s.phase === "closed") return done(input.kind === "say" ? "We're out of time. Press End to get your written report." : ROUND_SILENT);
  if (input.kind === "wrap") return s.phase === "wrap" ? done(ROUND_SILENT) : wrap(`${ack()} `);
  if (input.kind === "silence") {
    if (s.phase === "wrap") return done(ROUND_SILENT);
    if (s.phase === "overview") return done("Take your time. Starting from the entry point usually works well.");
    return done(pick(["Take your time. You can click into the file and point at the lines you mean.", "Talk me through what you're thinking.", "Where would you start with that one?"], s.turns));
  }

  const text = input.text;
  switch (s.phase) {
    case "overview": {
      if (wordCount(text) < OVERVIEW_WORDS && !s.followedUp) {
        s.followedUp = true;
        s.followUps.push("overview");
        return done(OVERVIEW_FOLLOW_UP);
      }
      return askNext(`${ack()} Let's dig into some specifics. `);
    }
    case "probes": {
      const p = current();
      if (p && CLARIFY_RE.test(text) && wordCount(text) < 20) return done(`Sure. ${spoken(p)}`);
      if (frac >= 0.92) return wrap(`${ack()} `);
      if (p && !s.followedUp && isThin(text)) {
        s.followedUp = true;
        s.followUps.push(p.id);
        return done(wordCount(text) < THIN_WORDS ? pick(FOLLOW_UPS_SHORT, s.turns) : pick(FOLLOW_UPS_WHY, s.turns));
      }
      return askNext(`${ack()} `);
    }
    case "wrap": {
      s.phase = "closed";
      return done(`${asksQuestion(text) ? "Good question. In a real loop I'd answer that about the team; here, the report covers how this went. " : ""}${CLOSING}`);
    }
  }
  return done(ack());
}
