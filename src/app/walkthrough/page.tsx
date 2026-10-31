import { Tag } from "@/components/badges";
import { PastRounds } from "@/components/rounds/PastRounds";
import { RoundSetup } from "@/components/rounds/RoundSetup";
import { requireOnboardedUser } from "@/lib/auth/require-goals";
import { COMPANIES } from "@/lib/engine/companies";
import { claudeEnabled } from "@/lib/interview/claude";
import { listRounds } from "@/lib/rounds";
import { walkthroughTitle } from "@/lib/walkthrough";
import { MAX_FILES, MAX_TOTAL_BYTES } from "@/lib/walkthrough/artifact";
import { SAMPLES } from "@/lib/walkthrough/samples";
import { OwnCodeForm } from "./OwnCodeForm";

export default async function WalkthroughPage() {
  const { user, goals } = await requireOnboardedUser();
  const rounds = await listRounds(user.id, "walkthrough");
  const done = new Set(rounds.filter((r) => r.endedAt).map((r) => r.topicId));
  const companies = [...COMPANIES]
    .sort((a, b) => Number(goals.targetCompanies.includes(b.id)) - Number(goals.targetCompanies.includes(a.id)))
    .map((c) => ({ id: c.id, name: c.name }));

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10">
      <h1 className="text-2xl font-semibold">Code walkthrough</h1>
      <p className="mt-1 text-muted">
        Take-homes now usually come with a walkthrough, and many loops have a project deep dive: you walk an interviewer through code you wrote, and
        they probe why you built it that way. Practice on a sample take-home, or bring your own code.
      </p>

      <div className="card mt-6 space-y-1 p-4 text-sm">
        <p>
          <span className="font-medium">How it works:</span> the code sits in an editor next to the conversation. The interviewer asks for an overview
          first, then points at specific files and lines (decisions, risky spots, missing tests) and asks why. Edit or annotate the code to point at
          things. Near the end you&apos;re asked what you&apos;d improve. Afterwards you get a report on how well you explained and defended it.
        </p>
        <p>
          <span className="font-medium">Interviewer:</span>{" "}
          {claudeEnabled()
            ? "Claude, reading your code and a quick static scan of it."
            : "a scripted interviewer that asks about what a static scan of the code finds (set ANTHROPIC_API_KEY to use Claude)."}{" "}
          Voice works in Chrome and Edge; use headphones. Typing always works.
        </p>
      </div>

      <h2 className="mt-8 text-lg font-semibold">Sample take-homes</h2>
      <ul className="mt-3 space-y-3">
        {SAMPLES.map((s) => (
          <li key={s.id} className="card p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{s.title}</span>
              <Tag>{s.language}</Tag>
              <Tag>
                {Object.keys(s.files).length} files · {Object.values(s.files).reduce((n, f) => n + f.split("\n").length, 0)} lines
              </Tag>
              {done.has(s.id) && <Tag tone="good">Done</Tag>}
            </div>
            <p className="mt-1 text-sm">{s.summary}</p>
            <details className="mt-1 text-sm">
              <summary className="cursor-pointer text-muted">The brief</summary>
              <p className="mt-1 text-muted">{s.brief}</p>
            </details>
            <RoundSetup kind="walkthrough" topic={s.id} targets={goals.targetCompanies} minutes={[20, 30, 45]} defaultMinutes={30} />
          </li>
        ))}
      </ul>

      <h2 className="mt-8 text-lg font-semibold">Bring your own code</h2>
      <p className="mt-1 text-sm text-muted">
        Paste the files you&apos;d walk through: a take-home you submitted or a project from your resume. Up to {MAX_FILES} files and{" "}
        {MAX_TOTAL_BYTES / 1000} KB in total. Pick the parts that show your decisions; you don&apos;t need the whole repo. Your code stays in this
        app&apos;s database{claudeEnabled() ? " and is sent to Claude during the round" : ""}.
      </p>
      <OwnCodeForm companies={companies} defaultCompany={goals.targetCompanies[0] ?? ""} />

      <PastRounds rounds={rounds} titleOf={(r) => walkthroughTitle(r.topicId, r.artifact)} />
    </main>
  );
}
