import test from "node:test";
import assert from "node:assert/strict";
import {
  completionEndpoint,
  parseDurationRange,
  parseSubtitle,
  secondsToTimestamp,
  splitTranscriptIntoChunks,
  timestampToSeconds,
  transcriptionEndpoint,
  validatePublicHttpUrl,
} from "./lib.js";

test("parses subtitle cues with SRT and VTT timestamps", () => {
  const cues = parseSubtitle("1\n00:29:59,500 --> 00:30:01,000\nHello\n\n00:30:02.000 --> 00:30:03.250\nWorld");
  assert.deepEqual(cues, [
    { start: 1799.5, end: 1801, text: "Hello" },
    { start: 1802, end: 1803.25, text: "World" },
  ]);
});

test("groups transcript cues by their 30-minute timestamp windows", () => {
  const chunks = splitTranscriptIntoChunks(
    [{ start: 1799, end: 1801, text: "crosses boundary" }],
    3601,
  );
  assert.equal(chunks.length, 3);
  assert.match(chunks[0].text, /crosses boundary/);
  assert.match(chunks[1].text, /crosses boundary/);
  assert.equal(chunks[2].end, 3601);
});

test("formats timestamps and resolves OpenRouter or generic completion endpoints", () => {
  assert.equal(timestampToSeconds("01:02:03.500"), 3723.5);
  assert.equal(secondsToTimestamp(3723), "01:02:03");
  assert.equal(completionEndpoint("https://openrouter.ai"), "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(completionEndpoint("https://api.example.test/v1"), "https://api.example.test/v1/chat/completions");
  assert.equal(transcriptionEndpoint("https://openrouter.ai"), "https://openrouter.ai/api/v1/audio/transcriptions");
});

test("validates the requested clip duration range", () => {
  assert.deepEqual(parseDurationRange("30-60"), { min: 30, max: 60 });
  assert.throws(() => parseDurationRange("60-30"), /minimum/);
});

test("rejects local and private API endpoints", async () => {
  await assert.rejects(validatePublicHttpUrl("http://127.0.0.1:3001"), /privat/);
  await assert.rejects(validatePublicHttpUrl("http://localhost:3001"), /lokal/);
  await assert.rejects(validatePublicHttpUrl("file:///etc/passwd"), /HTTP\/HTTPS/);
});
