"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth/session";
import { COMPANY_BY_ID } from "@/lib/engine/companies";
import { PERSONAS } from "@/lib/interview/types";
import { createRound } from "@/lib/rounds";
import { getGoals } from "@/lib/track";
import { walkthroughArtifactSchema } from "@/lib/walkthrough/artifact";
import { OWN_TOPIC } from "@/lib/walkthrough";

const ownSchema = z.object({
  minutes: z.union([z.literal(20), z.literal(30), z.literal(45), z.literal(60)]),
  persona: z.enum(PERSONAS),
  company: z
    .string()
    .max(40)
    .transform((c) => (c && COMPANY_BY_ID[c] ? c : null)),
  title: z.string(),
  description: z.string(),
  context: z.string(),
  files: z.array(z.object({ path: z.string(), content: z.string() })).max(40),
});

export type OwnWalkthroughInput = z.input<typeof ownSchema>;

/**
 * Starts a walkthrough of the candidate's own pasted code and opens its room.
 * Returns an error message instead when the code doesn't pass the limits.
 */
export async function startOwnWalkthroughAction(input: OwnWalkthroughInput): Promise<{ error: string }> {
  const user = await requireUser();
  const p = ownSchema.safeParse(input);
  if (!p.success) return { error: "Something in the form is missing. Check the length, style and files." };
  const files: Record<string, string> = {};
  for (const f of p.data.files) {
    const path = f.path.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!path && !f.content.trim()) continue;
    if (files[path] !== undefined) return { error: `Two files are called ${path}.` };
    files[path] = f.content;
  }
  const artifact = walkthroughArtifactSchema.safeParse({ title: p.data.title, description: p.data.description, context: p.data.context, files, notes: "" });
  if (!artifact.success) return { error: artifact.error.issues[0]?.message ?? "Check the files and try again." };
  const goals = await getGoals(user.id);
  const id = await createRound(
    user.id,
    "walkthrough",
    OWN_TOPIC,
    { minutes: p.data.minutes, persona: p.data.persona, company: p.data.company, level: goals?.level ?? "mid" },
    artifact.data,
  );
  redirect(`/walkthrough/${id}`);
}
