const subtitleStyles = {
  classicYellow: {
    name: "Kuning Klasik",
    primary: "&H0000D7FF",
    outline: "&H00000000",
    back: "&H80000000",
    borderStyle: 1,
    outlineWidth: 3,
    bold: -1,
  },
  whiteOutline: {
    name: "Putih Outline Tebal",
    primary: "&H00FFFFFF",
    outline: "&H00000000",
    back: "&H80000000",
    borderStyle: 1,
    outlineWidth: 5,
    bold: -1,
  },
  darkBox: {
    name: "Kotak Gelap Transparan",
    primary: "&H00FFFFFF",
    outline: "&H80000000",
    back: "&H80000000",
    borderStyle: 3,
    outlineWidth: 14,
    bold: 0,
  },
};

export function createTimedSubtitleCues(cues, clipStart, clipEnd, fallbackText, idPrefix) {
  const clipDuration = clipEnd - clipStart;
  let subtitleCues = cues.flatMap((cue, cueIndex) => {
    const overlapStart = Math.max(clipStart, cue.start);
    const overlapEnd = Math.min(clipEnd, cue.end);
    const text = String(cue.text ?? "").trim();
    if (!text || overlapEnd <= overlapStart) return [];
    return [{
      id: `${idPrefix}-cue-${cueIndex}`,
      start: Math.max(0, overlapStart - clipStart),
      end: Math.min(clipDuration, overlapEnd - clipStart),
      text,
    }];
  });
  if (subtitleCues.length === 0 || subtitleCues.some((cue) => cue.end - cue.start > Math.max(10, clipDuration * 0.75))) {
    const text = String(fallbackText ?? "").trim();
    subtitleCues = text
      ? [{ id: `${idPrefix}-cue-ai`, start: 0, end: clipDuration, text }]
      : [];
  }
  return subtitleCues;
}

function assTime(seconds) {
  const centiseconds = Math.max(0, Math.round(seconds * 100));
  const hours = Math.floor(centiseconds / 360000);
  const minutes = Math.floor((centiseconds % 360000) / 6000);
  const remaining = (centiseconds % 6000) / 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${remaining.toFixed(2).padStart(5, "0")}`;
}

function escapeAssText(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, "\\N");
}

export function createAssDocument({
  subtitles,
  trimStart,
  trimEnd,
  style = "classicYellow",
  fontSize = 54,
  position = "safeBottom",
}) {
  const selectedStyle = subtitleStyles[style];
  if (!selectedStyle) throw new Error("Preset subtitle tidak dikenal.");
  const alignment = 2;
  const marginV = position === "middleBottom" ? 560 : 300;
  const styleLine = [
    "Style: Default,DejaVu Sans",
    fontSize,
    selectedStyle.primary,
    "&H000000FF",
    selectedStyle.outline,
    selectedStyle.back,
    selectedStyle.bold,
    0,
    0,
    0,
    100,
    100,
    0,
    0,
    selectedStyle.borderStyle,
    selectedStyle.outlineWidth,
    1,
    alignment,
    36,
    36,
    marginV,
    1,
  ].join(",");
  const dialogues = subtitles.flatMap((cue) => {
    const start = Math.max(Number(cue.start), trimStart);
    const end = Math.min(Number(cue.end), trimEnd);
    const text = String(cue.text ?? "").trim();
    if (!text || end <= start) return [];
    return [`Dialogue: 0,${assTime(start - trimStart)},${assTime(end - trimStart)},Default,,0,0,0,,${escapeAssText(text)}`];
  });
  return [
    "[Script Info]",
    "Title: Clipper Yuk Studio Subtitles",
    "ScriptType: v4.00+",
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "PlayResX: 1080",
    "PlayResY: 1920",
    "",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    styleLine,
    "",
    "[Events]",
    "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text",
    ...dialogues,
    "",
  ].join("\n");
}

function filterPath(filePath) {
  return filePath
    .replace(/\\/g, "\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

function wrapTitle(text, fontSize) {
  const maxCharacters = Math.max(10, Math.floor(30 * 64 / fontSize));
  return String(text).split(/\r?\n/).flatMap((line) => {
    const words = line.split(/\s+/).filter(Boolean);
    const rows = [];
    let row = "";
    for (const word of words) {
      if (row && `${row} ${word}`.length > maxCharacters) {
        rows.push(row);
        row = word;
      } else {
        row = row ? `${row} ${word}` : word;
      }
    }
    if (row) rows.push(row);
    return rows;
  }).join("\n");
}

export function createTitleText(title, fontSize) {
  return wrapTitle(title, fontSize);
}

export function createPortraitFilterGraph({
  layout,
  pan = 0,
  zoom = 1,
  titleFile = null,
  titlePreset = "viral",
  titlePosition = "top",
  titleFontSize = 64,
  subtitleFile = null,
}) {
  const filters = [];
  if (layout === "portrait") {
    filters.push(`[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,scale=w='trunc(iw*${zoom}/2)*2':h='trunc(ih*${zoom}/2)*2',crop=1080:1920:x='(iw-ow)/2+(${pan}/100)*(iw-ow)/2':y='(ih-oh)/2',setsar=1[base]`);
  } else if (layout === "blurred") {
    filters.push("[0:v]split=2[background][foreground]");
    filters.push("[background]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=28:steps=2[blurred]");
    filters.push("[foreground]scale=1080:1920:force_original_aspect_ratio=decrease,setsar=1[sharp]");
    filters.push("[blurred][sharp]overlay=(W-w)/2:(H-h)/2,setsar=1[base]");
  } else if (layout === "split") {
    filters.push("[0:v]scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960,setsar=1[top]");
    filters.push("[1:v]scale=1080:960:force_original_aspect_ratio=increase,crop=1080:960,setsar=1[bottom]");
    filters.push("[top][bottom]vstack=inputs=2,setsar=1[base]");
  } else {
    throw new Error("Preset layout video tidak dikenal.");
  }

  let currentLabel = "base";
  if (titleFile) {
    const presets = {
      viral: "fontcolor=0xFACC15:bordercolor=black:borderw=5",
      redBox: "fontcolor=white:box=1:boxcolor=0xDC2626@1:boxborderw=20",
      cleanWhite: "fontcolor=white:shadowcolor=black@0.8:shadowx=3:shadowy=3",
      whiteBox: "fontcolor=black:box=1:boxcolor=white@1:boxborderw=20",
    };
    const preset = presets[titlePreset];
    if (!preset) throw new Error("Preset judul tidak dikenal.");
    const y = titlePosition === "centerTop" ? "h*0.30" : "h*0.15";
    filters.push(`[${currentLabel}]drawtext=textfile='${filterPath(titleFile)}':expansion=none:font='DejaVu Sans':fontsize=${titleFontSize}:fontcolor=white:${preset}:x=(w-text_w)/2:y=${y}:line_spacing=12,format=yuv420p[titled]`);
    currentLabel = "titled";
  }
  if (subtitleFile) {
    filters.push(`[${currentLabel}]subtitles=filename='${filterPath(subtitleFile)}':original_size=1080x1920[vout]`);
    currentLabel = "vout";
  }
  return { filterComplex: filters.join(";"), videoLabel: `[${currentLabel}]` };
}
