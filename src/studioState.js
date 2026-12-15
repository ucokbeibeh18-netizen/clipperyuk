export const studioEditStorageKey = "clipper-yuk-studio-edits-v1";
export const selectedStudioClipStorageKey = "clipper-yuk-studio-selected-clip";

export function readStudioEdits() {
  try {
    const stored = JSON.parse(localStorage.getItem(studioEditStorageKey) || "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

export function createDefaultStudioEdit(clip) {
  const duration = Math.max(0.1, Number(clip.durationSeconds) || 30);
  return {
    trimStart: 0,
    trimEnd: duration,
    layout: "portrait",
    pan: 0,
    zoom: 1,
    showSafeZones: true,
    title: {
      enabled: true,
      text: clip.titleText || clip.title || "",
      preset: "viral",
      position: "top",
      fontSize: 64,
    },
    subtitles: Array.isArray(clip.subtitleCues) && clip.subtitleCues.length > 0
      ? clip.subtitleCues.map((cue, index) => ({
        id: cue.id || `clip-cue-${index}`,
        start: Number(cue.start),
        end: Number(cue.end),
        text: String(cue.text ?? ""),
      }))
      : clip.transcriptSnippet
        ? [{ id: "clip-transcript", start: 0, end: duration, text: clip.transcriptSnippet }]
        : [],
    subtitleEnabled: Boolean(clip.transcriptSnippet || clip.subtitleCues?.length),
    subtitleStyle: "classicYellow",
    subtitleFontSize: 54,
    subtitlePosition: "safeBottom",
    companionAssetId: "",
    muteCompanionAudio: true,
  };
}

export function resolveStudioEdit(clip, saved) {
  const defaults = createDefaultStudioEdit(clip);
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return defaults;
  return {
    ...defaults,
    ...saved,
    title: { ...defaults.title, ...(saved.title && typeof saved.title === "object" ? saved.title : {}) },
    subtitles: Array.isArray(saved.subtitles) ? saved.subtitles : defaults.subtitles,
  };
}

export function createRenderRequest(clip, edit) {
  return {
    clipKey: clip.key,
    trimStart: edit.trimStart,
    trimEnd: edit.trimEnd,
    layout: edit.layout,
    pan: edit.pan,
    zoom: edit.zoom,
    companionAssetId: edit.companionAssetId,
    muteCompanionAudio: edit.muteCompanionAudio,
    title: edit.title,
    subtitles: edit.subtitleEnabled ? edit.subtitles : [],
    subtitleStyle: edit.subtitleStyle,
    subtitleFontSize: edit.subtitleFontSize,
    subtitlePosition: edit.subtitlePosition,
  };
}
