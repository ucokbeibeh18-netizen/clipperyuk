import test from "node:test";
import assert from "node:assert/strict";
import {
  createAssDocument,
  createPortraitFilterGraph,
  createTitleText,
  createTimedSubtitleCues,
} from "./studio.js";

test("creates styled ASS cues clipped to the selected trim range", () => {
  const document = createAssDocument({
    subtitles: [
      { start: 0, end: 2, text: "outside" },
      { start: 1, end: 4, text: "Hello {world}" },
    ],
    trimStart: 2,
    trimEnd: 5,
    style: "whiteOutline",
    fontSize: 52,
    position: "safeBottom",
  });
  assert.match(document, /PlayResX: 1080/);
  assert.match(document, /Style: Default,DejaVu Sans,52/);
  assert.match(document, /Dialogue: 0,0:00:00\.00,0:00:02\.00,Default/);
  assert.match(document, /Hello \\{world\\}/);
  assert.doesNotMatch(document, /outside/);
});

test("builds every supported layout and renders title and subtitle overlays", () => {
  const portrait = createPortraitFilterGraph({
    layout: "portrait",
    pan: 20,
    zoom: 1.4,
    titleFile: "/tmp/render-title.txt",
    titlePreset: "redBox",
    subtitleFile: "/tmp/render-subtitles.ass",
  });
  assert.match(portrait.filterComplex, /crop=1080:1920/);
  assert.match(portrait.filterComplex, /drawtext=/);
  assert.match(portrait.filterComplex, /subtitles=/);
  assert.equal(portrait.videoLabel, "[vout]");

  const blurred = createPortraitFilterGraph({ layout: "blurred" });
  assert.match(blurred.filterComplex, /gblur=sigma=28/);
  const split = createPortraitFilterGraph({ layout: "split" });
  assert.match(split.filterComplex, /vstack=inputs=2/);
});

test("wraps titles for the final portrait canvas", () => {
  assert.match(createTitleText("One two three four five six seven eight nine ten", 64), /\n/);
});

test("maps source subtitle timestamps into clip-relative subtitle cues", () => {
  const cues = createTimedSubtitleCues([
    { start: 9, end: 11, text: "starts before clip" },
    { start: 11, end: 13, text: "inside clip" },
    { start: 20, end: 22, text: "outside clip" },
  ], 10, 15, "AI fallback", "clip-one");
  assert.deepEqual(cues, [
    { id: "clip-one-cue-0", start: 0, end: 1, text: "starts before clip" },
    { id: "clip-one-cue-1", start: 1, end: 3, text: "inside clip" },
  ]);
});

test("uses the AI transcript snippet if the only subtitle is a whole-segment transcript", () => {
  assert.deepEqual(createTimedSubtitleCues([
    { start: 0, end: 1800, text: "entire segment transcript" },
  ], 300, 360, "clip-specific words", "clip-two"), [
    { id: "clip-two-cue-ai", start: 0, end: 60, text: "clip-specific words" },
  ]);
});
