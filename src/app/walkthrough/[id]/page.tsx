import { notFound } from "next/navigation";
import { generateRoundReportAction } from "@/app/rounds/actions";
import { RoundReportView } from "@/components/rounds/RoundReportView";
import { requireOnboardedUser } from "@/lib/auth/require-goals";
import { claudeEnabled } from "@/lib/interview/claude";
import { getRound, roundClock } from "@/lib/rounds";
import type { RoundKindDef } from "@/lib/rounds/kind";
import { initialWalkthroughArtifact, walkthroughKind, walkthroughTitle } from "@/lib/walkthrough";
import { walkthroughArtifactSchema } from "@/lib/walkthrough/artifact";
import { SAMPLE_BY_ID } from "@/lib/walkthrough/samples";
import { WalkthroughReportSection } from "./WalkthroughReportSection";
import { WalkthroughRoom } from "./WalkthroughRoom";

export default async function WalkthroughRoundPage({ params }: PageProps<"/walkthrough/[id]">) {
  const { id } = await params;
  const { user } = await requireOnboardedUser();
  const round = await getRound(id, user.id);
  if (!round || round.kind !== "walkthrough" || !walkthroughKind.topics.some((t) => t.id === round.topicId)) notFound();
  const parsed = walkthroughArtifactSchema.safeParse(round.artifact);
  const artifact = parsed.success ? parsed.data : initialWalkthroughArtifact(round.topicId);
  const title = walkthroughTitle(round.topicId, artifact);
  const sample = SAMPLE_BY_ID.get(round.topicId);

  if (round.endedAt) {
    return (
      <RoundReportView round={round} def={walkthroughKind as unknown as RoundKindDef} title={title} usesClaude={claudeEnabled()} generate={generateRoundReportAction}>
        <WalkthroughReportSection topicId={round.topicId} artifact={artifact} extra={round.report?.extra} />
      </RoundReportView>
    );
  }
  return (
    <WalkthroughRoom
      key={id}
      roundId={id}
      title={title}
      brief={sample ? sample.brief : artifact.context}
      description={artifact.description}
      entry={sample?.entry}
      minutes={round.config.minutes}
      // A server component renders once per request, so reading the clock here is safe.
      elapsedAtRender={round.startedAt ? roundClock(round) : null}
      initialTranscript={round.transcript}
      initialArtifact={artifact}
    />
  );
}
