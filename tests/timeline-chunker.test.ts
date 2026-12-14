import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  chunkTranscriptSegments,
  type TimelineSegment,
} from "@/lib/analysis/chunker";
import { parseSubtitles } from "@/lib/providers/transcript/srt-parser";

describe("chronological timeline chunking", () => {
  it("splits long transcripts into overlapping chronological windows", () => {
    const segments: TimelineSegment[] = [];
    for (let i = 0; i < 70; i++) {
      segments.push({
        segmentIndex: i,
        startSec: i * 10,
        endSec: (i + 1) * 10,
        text: `Segment ${i}`,
      });
    }

    const chunks = chunkTranscriptSegments(segments, {
      chunkDurationSec: 300,
      overlapSec: 30,
    });

    assert.ok(chunks.length >= 3);
    assert.equal(chunks[0].startSec, 0);
    assert.equal(chunks[0].endSec, 300);
    assert.ok(chunks[1].startSec < chunks[0].endSec);
    assert.equal(chunks[chunks.length - 1].endSec, 700);
  });

  it("returns single chunk for short transcripts", () => {
    const chunks = chunkTranscriptSegments([
      { segmentIndex: 0, startSec: 0, endSec: 20, text: "Short clip" },
    ]);
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0].segments.length, 1);
  });
});

describe("SRT & WebVTT subtitle parser", () => {
  it("parses standard SRT cues including speaker prefixes", () => {
    const srt = `1
00:00:01,500 --> 00:00:05,250
[Host]: Welcome back to the studio.

2
00:00:06,000 --> 00:00:11,000
Here is <b>why</b> short clips work.
`;
    const parsed = parseSubtitles(srt, "srt");
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].segmentIndex, 0);
    assert.equal(parsed[0].startSec, 1.5);
    assert.equal(parsed[0].endSec, 5.25);
    assert.equal(parsed[0].speaker, "Host");
    assert.equal(parsed[0].text, "Welcome back to the studio.");
    assert.equal(parsed[1].text, "Here is why short clips work.");
  });

  it("parses WebVTT cues and ignores header blocks", () => {
    const vtt = `WEBVTT

00:00.000 --> 00:04.500 align:start
Opening hook line

00:05.000 --> 00:09.200
Second line
continues here
`;
    const parsed = parseSubtitles(vtt, "vtt");
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].startSec, 0);
    assert.equal(parsed[0].endSec, 4.5);
    assert.equal(parsed[1].text, "Second line continues here");
  });
});
