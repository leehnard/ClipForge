import { prisma } from "../src/lib/db";
import { hashPassword } from "../src/lib/auth/password";

const DEMO_PROJECT_ID = "demo-sample-creator-podcast";

async function main() {
  const demoUser = await prisma.user.upsert({
    where: { email: "demo@clipforge.local" },
    update: {
      name: "Demo Creator",
      isDemo: true,
    },
    create: {
      email: "demo@clipforge.local",
      name: "Demo Creator",
      passwordHash: hashPassword("clipforge-demo"),
      role: "CREATOR",
      isDemo: true,
    },
  });

  // Sample metadata-only project: intentionally has NO fake SourceVideo or fake RenderOutput files.
  // Used strictly so evaluators can preview transcript + candidate rationale UI before uploading real footage.
  await prisma.project.upsert({
    where: { id: DEMO_PROJECT_ID },
    update: {
      title: "Sample Demo: Creator Podcast Walkthrough (Metadata Only)",
      description:
        "Clearly marked sample transcript and AI candidate metadata. Upload your own MP4/MOV/WebM video in a new project to run real FFmpeg audio extraction, transcription, and 9:16 MP4 rendering.",
      isDemoData: true,
      ownershipConfirmed: true,
      status: "READY_FOR_REVIEW",
    },
    create: {
      id: DEMO_PROJECT_ID,
      userId: demoUser.id,
      title: "Sample Demo: Creator Podcast Walkthrough (Metadata Only)",
      description:
        "Clearly marked sample transcript and AI candidate metadata. Upload your own MP4/MOV/WebM video in a new project to run real FFmpeg audio extraction, transcription, and 9:16 MP4 rendering.",
      referenceUrl: null,
      ownershipConfirmed: true,
      ownershipConfirmedAt: new Date(),
      isDemoData: true,
      status: "READY_FOR_REVIEW",
    },
  });

  const existingSegments = await prisma.transcriptSegment.count({
    where: { projectId: DEMO_PROJECT_ID },
  });

  if (existingSegments === 0) {
    await prisma.transcriptSegment.createMany({
      data: [
        {
          projectId: DEMO_PROJECT_ID,
          segmentIndex: 0,
          startSec: 0,
          endSec: 18,
          text: "Most creators spend four hours editing a one-hour recording before realizing only ninety seconds actually hold attention.",
          speaker: "spk_1",
          confidence: 0.98,
          provider: "sample-metadata",
        },
        {
          projectId: DEMO_PROJECT_ID,
          segmentIndex: 1,
          startSec: 18,
          endSec: 36,
          text: "Here is the workflow shift that cut my post-production time in half without sacrificing retention.",
          speaker: "spk_1",
          confidence: 0.97,
          provider: "sample-metadata",
        },
        {
          projectId: DEMO_PROJECT_ID,
          segmentIndex: 2,
          startSec: 40,
          endSec: 65,
          text: "First, never start a vertical clip with 'Hey guys welcome back'. Start directly at the tension point or surprising number.",
          speaker: "spk_1",
          confidence: 0.98,
          provider: "sample-metadata",
        },
        {
          projectId: DEMO_PROJECT_ID,
          segmentIndex: 3,
          startSec: 72,
          endSec: 98,
          text: "Wait — you literally threw away your fancy camera rig and filmed that million-view tutorial on a desk lamp and a phone?",
          speaker: "spk_2",
          confidence: 0.96,
          provider: "sample-metadata",
        },
        {
          projectId: DEMO_PROJECT_ID,
          segmentIndex: 4,
          startSec: 98,
          endSec: 122,
          text: "Yes! Audio clarity and pacing beat cinema lenses every single time on mobile feeds. Even I laughed when the cheap mic outperformed our studio setup.",
          speaker: "spk_1",
          confidence: 0.97,
          provider: "sample-metadata",
        },
      ],
    });
  }

  const existingCandidates = await prisma.clipCandidate.count({
    where: { projectId: DEMO_PROJECT_ID },
  });

  if (existingCandidates === 0) {
    const sampleCandidates = [
      {
        title: "Why 90 Seconds Matters More Than 4 Hours of Editing",
        startSec: 0,
        endSec: 36,
        durationSec: 36,
        transcriptExcerpt:
          "Most creators spend four hours editing a one-hour recording before realizing only ninety seconds actually hold attention. Here is the workflow shift that cut my post-production time in half without sacrificing retention.",
        selectionReason:
          "Strong contrarian opening hook with concrete numbers (4 hours vs 90 seconds) and an immediate payoff promise.",
        score: 91,
        tags: ["hook", "insight"],
        suggestedCropMode: "CENTER" as const,
      },
      {
        title: "Stop Starting Shorts With 'Hey Guys Welcome Back'",
        startSec: 40,
        endSec: 65,
        durationSec: 25,
        transcriptExcerpt:
          "First, never start a vertical clip with 'Hey guys welcome back'. Start directly at the tension point or surprising number.",
        selectionReason:
          "Actionable lesson delivered concisely with an immediately memorable rule creators can apply.",
        score: 86,
        tags: ["insight", "story"],
        suggestedCropMode: "CENTER" as const,
      },
      {
        title: "The Desk Lamp + Phone Setup That Beat a Studio Rig",
        startSec: 72,
        endSec: 122,
        durationSec: 50,
        transcriptExcerpt:
          "Wait — you literally threw away your fancy camera rig and filmed that million-view tutorial on a desk lamp and a phone? Yes! Audio clarity and pacing beat cinema lenses every single time on mobile feeds. Even I laughed when the cheap mic outperformed our studio setup.",
        selectionReason:
          "High-energy Q&A surprise followed by a relatable, slightly comedic proof point.",
        score: 88,
        tags: ["high energy", "funny", "story"],
        suggestedCropMode: "AUTO" as const,
      },
    ];

    for (const item of sampleCandidates) {
      const candidate = await prisma.clipCandidate.create({
        data: {
          projectId: DEMO_PROJECT_ID,
          title: item.title,
          startSec: item.startSec,
          endSec: item.endSec,
          durationSec: item.durationSec,
          transcriptExcerpt: item.transcriptExcerpt,
          selectionReason: item.selectionReason,
          score: item.score,
          tags: item.tags,
          status: "PROPOSED",
          suggestedCropMode: item.suggestedCropMode,
          aiProvider: "sample-metadata",
          aiModel: "demo-seed",
          isRecommendation: true,
        },
      });

      await prisma.clipEdit.create({
        data: {
          candidateId: candidate.id,
          startSec: item.startSec,
          endSec: item.endSec,
          titleText: item.title,
          captionSegmentsJson: [
            {
              id: `seed-${candidate.id}-1`,
              startSec: item.startSec,
              endSec: item.endSec,
              text: item.transcriptExcerpt,
            },
          ],
          captionTheme: "CLEAN",
          cropMode: item.suggestedCropMode,
          aspectRatio: "9:16",
          normalizeAudio: true,
        },
      });
    }
  }

  console.log("ClipForge seed complete:", {
    demoUserEmail: demoUser.email,
    demoProjectId: DEMO_PROJECT_ID,
  });
}

main()
  .catch((err) => {
    console.error("Seed failed:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
