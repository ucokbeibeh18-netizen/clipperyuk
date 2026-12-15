import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Captions,
  CheckCircle2,
  CircleHelp,
  Clapperboard,
  Clock3,
  Download,
  Film,
  LoaderCircle,
  Maximize2,
  MoveHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat2,
  Scissors,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import {
  createDefaultStudioEdit,
  createRenderRequest,
  readStudioEdits,
  resolveStudioEdit,
  selectedStudioClipStorageKey,
  studioEditStorageKey,
} from "./studioState.js";

function parseTime(value) {
  const parts = String(value).trim().replace(",", ".").split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const seconds = Number(parts.pop());
  const minutes = Number(parts.pop());
  const hours = parts.length ? Number(parts[0]) : 0;
  if (![hours, minutes, seconds].every(Number.isFinite) || minutes > 59 || seconds >= 60 || hours < 0 || minutes < 0 || seconds < 0) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

function parseSrt(text, duration) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r/g, "");
  const cues = normalized.split(/\n{2,}/).flatMap((block) => {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0) return [];
    const [startValue, endValue] = lines[timingIndex].split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const start = parseTime(startValue);
    const end = parseTime(endValue);
    const cueText = lines.slice(timingIndex + 1).join(" ").replace(/<[^>]*>/g, "").trim();
    if (start === null || end === null || end <= start || !cueText) return [];
    return [{ start, end: Math.min(end, duration), text: cueText }];
  });
  if (cues.length > 0) return cues.filter((cue) => cue.end > cue.start);
  const lines = normalized.split("\n").map((line) => line.trim()).filter(Boolean);
  const interval = duration / Math.max(lines.length, 1);
  return lines.map((line, index) => ({
    start: index * interval,
    end: Math.min(duration, (index + 1) * interval),
    text: line,
  }));
}

function formatClock(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(safe / 60);
  const remainder = (safe % 60).toFixed(1).padStart(4, "0");
  return `${String(minutes).padStart(2, "0")}:${remainder}`;
}

function Toggle({ checked, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`studio-toggle ${checked ? "on" : ""}`}
    >
      <span />
    </button>
  );
}

function PresetButton({ active, children, onClick }) {
  return (
    <button type="button" className={`preset-button ${active ? "active" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

function StudioEditor({ enabled, initialClip, refreshKey, onToast, onStorageChange }) {
  const [clips, setClips] = useState(() => initialClip ? [initialClip] : []);
  const [assets, setAssets] = useState([]);
  const [selectedKey, setSelectedKey] = useState(() => {
    try {
      return initialClip?.key || localStorage.getItem(selectedStudioClipStorageKey) || "";
    } catch {
      return initialClip?.key || "";
    }
  });
  const [edits, setEdits] = useState(readStudioEdits);
  const [playing, setPlaying] = useState(false);
  const [loopSegment, setLoopSegment] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [render, setRender] = useState(null);
  const [rendering, setRendering] = useState(false);
  const [outputUrl, setOutputUrl] = useState("");
  const [assetBusy, setAssetBusy] = useState(false);
  const [frameWidth, setFrameWidth] = useState(360);
  const videoRef = useRef(null);
  const blurVideoRef = useRef(null);
  const companionVideoRef = useRef(null);
  const frameRef = useRef(null);
  const notifiedRenderRef = useRef(new Set());

  const activeClip = clips.find((clip) => clip.key === selectedKey) || null;
  const defaultEdit = useMemo(() => activeClip ? createDefaultStudioEdit(activeClip) : null, [activeClip]);
  const edit = activeClip ? resolveStudioEdit(activeClip, edits[activeClip.key] || defaultEdit) : null;
  const videoUrl = activeClip
    ? `/api/studio/clips/${encodeURIComponent(activeClip.jobId)}/${encodeURIComponent(activeClip.fileName)}`
    : "";
  const activeSubtitle = edit?.subtitleEnabled
    ? edit.subtitles.find((cue) => currentTime >= Number(cue.start) && currentTime <= Number(cue.end))
    : null;
  const duration = Math.max(0.1, Number(activeClip?.durationSeconds) || Number(edit?.trimEnd) || 30);
  const canvasScale = frameWidth / 1080;

  const refreshLibrary = useCallback(async () => {
    try {
      const [clipResponse, assetResponse] = await Promise.all([
        fetch("/api/studio/clips"),
        fetch("/api/studio/assets"),
      ]);
      const [clipData, assetData] = await Promise.all([clipResponse.json(), assetResponse.json()]);
      if (!clipResponse.ok) throw new Error(clipData.error || "Gagal memuat daftar klip Studio.");
      if (!assetResponse.ok) throw new Error(assetData.error || "Gagal memuat video pendamping.");
      const availableClips = [...clipData.clips];
      if (initialClip?.key && !availableClips.some((clip) => clip.key === initialClip.key)) {
        availableClips.unshift(initialClip);
      }
      setClips(availableClips);
      setSelectedKey((selected) => {
        if (selected && availableClips.some((clip) => clip.key === selected)) return selected;
        if (initialClip?.key && availableClips.some((clip) => clip.key === initialClip.key)) return initialClip.key;
        return availableClips[0]?.key || "";
      });
      setAssets(assetData.assets);
    } catch (error) {
      onToast(error.message, "error");
    }
  }, [initialClip?.key, onToast]);

  useEffect(() => {
    if (!enabled) return;
    void refreshLibrary();
  }, [enabled, refreshLibrary, refreshKey]);

  useEffect(() => {
    if (refreshKey === 0) return;
    setRender(null);
    setRendering(false);
    setOutputUrl("");
  }, [refreshKey]);

  useEffect(() => {
    if (!initialClip?.key) return;
    setClips((current) => current.some((clip) => clip.key === initialClip.key) ? current : [initialClip, ...current]);
    setSelectedKey(initialClip.key);
  }, [initialClip]);

  useEffect(() => {
    if (!selectedKey) return;
    try {
      localStorage.setItem(selectedStudioClipStorageKey, selectedKey);
    } catch {
      onToast("Pilihan klip Studio tidak dapat disimpan di browser.", "error");
    }
  }, [selectedKey, onToast]);

  useEffect(() => {
    if (!frameRef.current) return undefined;
    const observer = new ResizeObserver((entries) => {
      setFrameWidth(entries[0]?.contentRect.width || 360);
    });
    observer.observe(frameRef.current);
    return () => observer.disconnect();
  }, [activeClip?.key]);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setOutputUrl("");
    if (videoRef.current) videoRef.current.pause();
  }, [selectedKey]);

  useEffect(() => {
    if (!render?.id || ["completed", "failed"].includes(render.status)) return undefined;
    let timer;
    let cancelled = false;
    const poll = async () => {
      try {
        const response = await fetch(`/api/renders/${encodeURIComponent(render.id)}`);
        const status = await response.json();
        if (!response.ok) throw new Error(status.error || "Status render tidak dapat dimuat.");
        if (cancelled) return;
        setRender(status);
        if (status.status === "completed") {
          setOutputUrl(status.fileUrl);
          setRendering(false);
          onStorageChange();
          const key = `${status.id}:completed`;
          if (!notifiedRenderRef.current.has(key)) {
            notifiedRenderRef.current.add(key);
            onToast("Render vertikal berhasil dibuat.");
          }
          return;
        }
        if (status.status === "failed") {
          setRendering(false);
          const key = `${status.id}:failed`;
          if (!notifiedRenderRef.current.has(key)) {
            notifiedRenderRef.current.add(key);
            onToast(status.error || "Render gagal.", "error");
          }
          return;
        }
        timer = window.setTimeout(poll, 750);
      } catch (error) {
        if (cancelled) return;
        setRendering(false);
        onToast(error.message, "error");
      }
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [render?.id, render?.status, onStorageChange, onToast]);

  function updateEdit(patch) {
    if (!activeClip) return;
    setEdits((current) => {
      const nextEdit = { ...resolveStudioEdit(activeClip, current[activeClip.key]), ...patch };
      const next = { ...current, [activeClip.key]: nextEdit };
      try {
        localStorage.setItem(studioEditStorageKey, JSON.stringify(next));
      } catch {
        onToast("Konfigurasi Studio tidak dapat disimpan di browser.", "error");
      }
      return next;
    });
  }

  function updateTitle(patch) {
    updateEdit({ title: { ...edit.title, ...patch } });
  }

  function seekTo(time) {
    const video = videoRef.current;
    if (!video) return;
    const bounded = Math.min(duration, Math.max(0, Number(time) || 0));
    video.currentTime = bounded;
    setCurrentTime(bounded);
  }

  function syncCompanionVideos() {
    const main = videoRef.current;
    if (!main) return;
    for (const companion of [blurVideoRef.current, companionVideoRef.current]) {
      if (!companion || companion.readyState < 1) continue;
      if (Math.abs(companion.currentTime - main.currentTime) > 0.15) companion.currentTime = main.currentTime;
      if (!main.paused && companion.paused) void companion.play().catch(() => {});
      if (main.paused && !companion.paused) companion.pause();
    }
  }

  function handleMainPlay() {
    setPlaying(true);
    syncCompanionVideos();
  }

  function handleMainPause() {
    setPlaying(false);
    for (const companion of [blurVideoRef.current, companionVideoRef.current]) companion?.pause();
  }

  async function togglePlayback() {
    const video = videoRef.current;
    if (!video) return;
    if (playing) {
      video.pause();
      setPlaying(false);
      return;
    }
    if (video.currentTime < edit.trimStart || video.currentTime >= edit.trimEnd) seekTo(edit.trimStart);
    try {
      await video.play();
      setPlaying(true);
    } catch (error) {
      onToast(`Video tidak dapat diputar: ${error.message}`, "error");
    }
  }

  function handleTimeUpdate() {
    const video = videoRef.current;
    if (!video) return;
    setCurrentTime(video.currentTime);
    syncCompanionVideos();
    if (loopSegment && playing && video.currentTime >= edit.trimEnd) {
      video.currentTime = edit.trimStart;
      setCurrentTime(edit.trimStart);
    }
  }

  function changeTrim(field, value) {
    const nextValue = Math.max(0, Math.min(duration, Number(value) || 0));
    if (field === "trimStart") {
      const nextStart = Math.min(nextValue, Math.max(0, edit.trimEnd - 0.1));
      updateEdit({ trimStart: nextStart });
      if (currentTime < nextStart || currentTime >= edit.trimEnd) seekTo(nextStart);
      return;
    }
    const nextEnd = Math.max(edit.trimStart + 0.1, nextValue);
    updateEdit({ trimEnd: Math.min(duration, nextEnd) });
    if (currentTime > nextEnd) seekTo(edit.trimStart);
  }

  async function uploadCompanion(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const formData = new FormData();
    formData.append("video", file);
    setAssetBusy(true);
    try {
      const response = await fetch("/api/studio/assets", { method: "POST", body: formData });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Video pendamping gagal diunggah.");
      await refreshLibrary();
      updateEdit({ companionAssetId: result.asset.id });
      onToast("Video pendamping tersimpan di workspace/assets.");
      onStorageChange();
    } catch (error) {
      onToast(error.message, "error");
    } finally {
      setAssetBusy(false);
    }
  }

  function importSubtitles() {
    if (!activeClip) return;
    const cues = parseSrt(pasteText, duration).map((cue, index) => ({ ...cue, id: `pasted-${Date.now()}-${index}` }));
    updateEdit({ subtitles: cues, subtitleEnabled: cues.length > 0 });
    setPasteOpen(false);
    setPasteText("");
    onToast(cues.length ? `${cues.length} baris subtitle dimuat.` : "Tidak ada baris subtitle untuk dimuat.", cues.length ? "success" : "error");
  }

  async function startRender() {
    if (!activeClip || rendering) return;
    if (edit.layout === "split" && !edit.companionAssetId) {
      onToast("Pilih atau unggah video pendamping untuk layout Split Screen.", "error");
      return;
    }
    setRendering(true);
    setOutputUrl("");
    try {
      const response = await fetch("/api/render-clip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(createRenderRequest(activeClip, edit)),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Render tidak dapat dimulai.");
      setRender(result.render);
      onToast("Render dimulai. Progres akan diperbarui otomatis.");
    } catch (error) {
      setRendering(false);
      onToast(error.message, "error");
    }
  }

  const layoutOptions = [
    { id: "portrait", title: "Full Portrait", detail: "Center crop 9:16", icon: <Maximize2 size={17} /> },
    { id: "blurred", title: "Blurred Background", detail: "Video utuh + latar blur", icon: <Film size={17} /> },
    { id: "split", title: "Split Screen", detail: "Video utama + pendamping", icon: <Clapperboard size={17} /> },
  ];
  const titleOptions = [
    { id: "viral", title: "Hook Kuning Tebal", sample: "VIRAL", css: "title-sample viral" },
    { id: "redBox", title: "Highlight Kotak Merah", sample: "HIGHLIGHT", css: "title-sample red-box" },
    { id: "cleanWhite", title: "Minimalis Putih Bersih", sample: "Minimal", css: "title-sample clean-white" },
    { id: "whiteBox", title: "Headline Kotak Putih", sample: "PODCAST", css: "title-sample white-box" },
  ];
  const subtitleOptions = [
    { id: "classicYellow", title: "Kuning Klasik" },
    { id: "whiteOutline", title: "Putih Outline Tebal" },
    { id: "darkBox", title: "Kotak Gelap Transparan" },
  ];

  return (
    <section className="panel mb-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-fuchsia-300"><span className="step-number studio-step">2</span> Studio Editor Visual 9:16</div>
          <h2 className="text-lg font-semibold text-white">Atur komposisi, judul, dan subtitle</h2>
          <p className="mt-1 text-xs text-slate-500">Pratinjau vertikal responsif; render akhir dibuat dalam resolusi 1080 × 1920.</p>
        </div>
        <button className="secondary-button text-xs" onClick={() => void refreshLibrary()}><RefreshCw size={14} /> Muat Ulang Klip</button>
      </div>

      <div className="mb-5 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto]">
        <div>
          <label className="field-label" htmlFor="studio-clip-select">Selector Klip</label>
          <select
            id="studio-clip-select"
            className="field-input"
            value={selectedKey}
            onChange={(event) => setSelectedKey(event.target.value)}
          >
            <option value="">Pilih klip hasil ekstraksi...</option>
            {clips.map((clip) => (
              <option value={clip.key} key={clip.key}>{clip.title} · {formatClock(clip.durationSeconds)}</option>
            ))}
          </select>
        </div>
        {activeClip && <div className="self-end rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-400">{formatClock(activeClip.durationSeconds)} · {formatBytes(activeClip.size)}</div>}
      </div>

      {!activeClip ? (
        <div className="empty-state rounded-xl border border-slate-800 bg-slate-950/50">
          <Film size={25} className="text-slate-500" />
          <p>Belum ada klip hasil ekstraksi di workspace/clips.</p>
          <p className="text-xs text-slate-600">Ekstrak klip di Tab 1, atau muat ulang daftar klip.</p>
        </div>
      ) : (
        <>
          <div className="studio-workbench">
            <div className="studio-main-column">
              <div className="studio-preview-wrap">
                <div className="studio-preview-frame" ref={frameRef}>
                  {edit.layout === "blurred" && <video ref={blurVideoRef} className="studio-blur-backdrop" src={videoUrl} muted playsInline aria-hidden="true" onLoadedMetadata={() => syncCompanionVideos()} />}
                  {edit.layout === "split" ? (
                    <div className="studio-split-preview">
                      <video ref={videoRef} className="studio-video" src={videoUrl} playsInline onTimeUpdate={handleTimeUpdate} onLoadedMetadata={(event) => { setCurrentTime(0); event.currentTarget.currentTime = edit.trimStart; }} onPlay={handleMainPlay} onPause={handleMainPause} />
                      {edit.companionAssetId
                        ? <video ref={companionVideoRef} className="studio-video" src={`/api/studio/assets/${encodeURIComponent(edit.companionAssetId)}`} muted={edit.muteCompanionAudio} loop playsInline onLoadedMetadata={() => syncCompanionVideos()} />
                        : <div className="studio-companion-empty"><Upload size={19} /><span>Pilih video pendamping</span></div>}
                    </div>
                  ) : (
                    <video
                      ref={videoRef}
                      className={`studio-video ${edit.layout === "blurred" ? "studio-video-contain" : "studio-video-cover"}`}
                      src={videoUrl}
                      playsInline
                      onTimeUpdate={handleTimeUpdate}
                      onLoadedMetadata={(event) => { setCurrentTime(0); event.currentTarget.currentTime = edit.trimStart; }}
                      onPlay={handleMainPlay}
                      onPause={handleMainPause}
                      style={edit.layout === "portrait" ? {
                        objectPosition: `${50 + (Number(edit.pan) || 0) / 2}% center`,
                        transform: `scale(${edit.zoom})`,
                      } : undefined}
                    />
                  )}
                  {edit.title.enabled && edit.title.text && (
                    <div
                      className={`studio-title-overlay ${edit.title.preset} ${edit.title.position}`}
                      style={{ fontSize: `${edit.title.fontSize * canvasScale}px` }}
                    >
                      {edit.title.text}
                    </div>
                  )}
                  {activeSubtitle && (
                    <div
                      className={`studio-subtitle-overlay ${edit.subtitleStyle} ${edit.subtitlePosition}`}
                      style={{ fontSize: `${edit.subtitleFontSize * canvasScale}px` }}
                    >
                      {activeSubtitle.text}
                    </div>
                  )}
                  {edit.showSafeZones && (
                    <div className="safe-zone-guides" aria-label="Panduan safe zone">
                      <div className="safe-right-zone"><span>AREA UI</span><div /><div /><div /></div>
                      <div className="safe-bottom-zone"><span>SAFE ZONE CAPTION / DESKRIPSI</span></div>
                    </div>
                  )}
                  <span className="preview-resolution">9:16 · 1080 × 1920</span>
                </div>
              </div>

              <div className="studio-playback-controls">
                <button className="primary-button" onClick={() => void togglePlayback()}><span>{playing ? <Pause size={16} /> : <Play size={16} />}</span>{playing ? "Pause" : "Play"}</button>
                <button className={`secondary-button ${loopSegment ? "control-active" : ""}`} onClick={() => setLoopSegment((value) => !value)}><Repeat2 size={16} /> Loop segmen {loopSegment ? "Aktif" : "Nonaktif"}</button>
                <span className="ml-auto flex items-center gap-1.5 text-xs tabular-nums text-slate-400"><Clock3 size={14} /> {formatClock(currentTime)} / {formatClock(duration)}</span>
              </div>

              <div className="trim-panel">
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-slate-300"><Scissors size={15} className="text-indigo-300" /> Timeline Trimmer <span className="text-slate-500">· presisi 0,1 detik</span></div>
                <div className="trim-row">
                  <label htmlFor="trim-start-range">Trim Start <strong>{formatClock(edit.trimStart)}</strong></label>
                  <input id="trim-start-range" type="range" min="0" max={duration} step="0.1" value={edit.trimStart} onChange={(event) => changeTrim("trimStart", event.target.value)} />
                  <input aria-label="Nilai Trim Start" className="trim-number" type="number" min="0" max={duration} step="0.1" value={Number(edit.trimStart).toFixed(1)} onChange={(event) => changeTrim("trimStart", event.target.value)} />
                </div>
                <div className="trim-row">
                  <label htmlFor="trim-end-range">Trim End <strong>{formatClock(edit.trimEnd)}</strong></label>
                  <input id="trim-end-range" type="range" min="0.1" max={duration} step="0.1" value={edit.trimEnd} onChange={(event) => changeTrim("trimEnd", event.target.value)} />
                  <input aria-label="Nilai Trim End" className="trim-number" type="number" min="0.1" max={duration} step="0.1" value={Number(edit.trimEnd).toFixed(1)} onChange={(event) => changeTrim("trimEnd", event.target.value)} />
                </div>
                <div className="trim-track"><span style={{ left: `${(edit.trimStart / duration) * 100}%`, right: `${100 - (edit.trimEnd / duration) * 100}%` }} /></div>
              </div>

              <section className="studio-section studio-layout-settings">
                <div className="studio-section-heading"><Maximize2 size={16} /><h3>Layout Preset</h3></div>
                <div className="layout-grid">
                  {layoutOptions.map((option) => (
                    <button type="button" className={`layout-card ${edit.layout === option.id ? "active" : ""}`} key={option.id} onClick={() => updateEdit({ layout: option.id })}>
                      {option.icon}<strong>{option.title}</strong><span>{option.detail}</span>
                    </button>
                  ))}
                </div>
                {edit.layout === "portrait" && (
                  <div className="adjustment-grid">
                    <label className="range-setting"><span><MoveHorizontal size={14} /> Horizontal Pan <b>{edit.pan}</b></span><input type="range" min="-100" max="100" step="1" value={edit.pan} onChange={(event) => updateEdit({ pan: Number(event.target.value) })} /></label>
                    <label className="range-setting"><span><ZoomIn size={14} /> Zoom <b>{Math.round(edit.zoom * 100)}%</b></span><input type="range" min="1" max="2" step="0.01" value={edit.zoom} onChange={(event) => updateEdit({ zoom: Number(event.target.value) })} /></label>
                  </div>
                )}
                {edit.layout === "split" && (
                  <div className="companion-picker">
                    <div className="flex items-center justify-between gap-2">
                      <label className="field-label mb-0" htmlFor="companion-select">Video pendamping / gameplay</label>
                      <label className="secondary-button cursor-pointer text-xs">
                        {assetBusy ? <LoaderCircle size={14} className="animate-spin" /> : <Upload size={14} />}
                        Unggah
                        <input className="sr-only" type="file" accept=".mp4,.mkv,video/mp4,video/x-matroska" onChange={uploadCompanion} disabled={assetBusy} />
                      </label>
                    </div>
                    <select id="companion-select" className="field-input mt-2" value={edit.companionAssetId} onChange={(event) => updateEdit({ companionAssetId: event.target.value })}>
                      <option value="">Pilih video yang pernah diunggah...</option>
                      {assets.map((asset) => <option value={asset.id} key={asset.id}>{asset.name} · {formatBytes(asset.size)}</option>)}
                    </select>
                    <label className="mt-3 flex items-center gap-2 text-xs text-slate-400">
                      <input type="checkbox" className="accent-indigo-500" checked={edit.muteCompanionAudio} onChange={(event) => updateEdit({ muteCompanionAudio: event.target.checked })} />
                      Mute audio video bawah (audio utama tetap)
                    </label>
                  </div>
                )}
              </section>

              <section className="studio-section studio-title-settings">
                <div className="studio-section-heading"><Captions size={16} /><h3>Teks Judul / Hook</h3><Toggle label="Aktifkan judul" checked={edit.title.enabled} onChange={(enabled) => updateTitle({ enabled })} /></div>
                <textarea className="field-input min-h-20 resize-y" value={edit.title.text} onChange={(event) => updateTitle({ text: event.target.value })} maxLength={500} placeholder="Tulis judul hook untuk klip ini" />
                <div className="title-preset-grid">
                  {titleOptions.map((option) => (
                    <button type="button" className={`title-preset-card ${edit.title.preset === option.id ? "active" : ""}`} key={option.id} onClick={() => updateTitle({ preset: option.id })}>
                      <span className={option.css}>{option.sample}</span><small>{option.title}</small>
                    </button>
                  ))}
                </div>
                <div className="adjustment-grid title-adjustments">
                  <label className="field-label">Posisi Vertikal Judul
                    <select className="field-input mt-1.5" value={edit.title.position} onChange={(event) => updateTitle({ position: event.target.value })}>
                      <option value="top">Atas</option><option value="centerTop">Tengah Atas</option>
                    </select>
                  </label>
                  <label className="range-setting"><span><ZoomIn size={14} /> Ukuran Font <b>{edit.title.fontSize}px</b></span><input type="range" min="28" max="120" step="1" value={edit.title.fontSize} onChange={(event) => updateTitle({ fontSize: Number(event.target.value) })} /></label>
                </div>
              </section>
            </div>

            <aside className="subtitle-panel">
              <div className="studio-section-heading"><Captions size={16} /><h3>Editor Subtitle</h3><Toggle label="Aktifkan burn-in subtitle" checked={edit.subtitleEnabled} onChange={(subtitleEnabled) => updateEdit({ subtitleEnabled })} /></div>
              <p className="mb-3 text-xs leading-5 text-slate-500">Baris awal diambil dari potongan transkrip AI. Edit timing dan teks sebelum render.</p>
              <button className="secondary-button mb-4 w-full" onClick={() => setPasteOpen(true)}><Upload size={15} /> Tempel / Paste Teks Subtitle</button>
              <div className="subtitle-cue-list">
                {edit.subtitles.map((cue, index) => (
                  <div className="subtitle-cue-card" key={cue.id || index}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-indigo-200">Baris {index + 1}</span>
                      <button className="icon-button cue-delete" aria-label={`Hapus baris ${index + 1}`} onClick={() => updateEdit({ subtitles: edit.subtitles.filter((_, cueIndex) => cueIndex !== index) })}><Trash2 size={14} /></button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="cue-time">Start
                        <input type="number" min="0" max={duration} step="0.1" value={Number(cue.start).toFixed(1)} onChange={(event) => {
                          const subtitles = [...edit.subtitles];
                          subtitles[index] = { ...cue, start: Number(event.target.value) };
                          updateEdit({ subtitles });
                        }} />
                      </label>
                      <label className="cue-time">End
                        <input type="number" min="0.1" max={duration} step="0.1" value={Number(cue.end).toFixed(1)} onChange={(event) => {
                          const subtitles = [...edit.subtitles];
                          subtitles[index] = { ...cue, end: Number(event.target.value) };
                          updateEdit({ subtitles });
                        }} />
                      </label>
                    </div>
                    <textarea className="field-input mt-2 min-h-16 resize-y text-xs" value={cue.text} maxLength={2000} onChange={(event) => {
                      const subtitles = [...edit.subtitles];
                      subtitles[index] = { ...cue, text: event.target.value };
                      updateEdit({ subtitles });
                    }} />
                  </div>
                ))}
                {edit.subtitles.length === 0 && <div className="subtitle-empty"><Captions size={20} /><span>Belum ada baris subtitle.</span></div>}
              </div>
              <button className="secondary-button mt-3 w-full" onClick={() => {
                const start = Math.max(0, Math.min(currentTime, duration - 0.2));
                updateEdit({ subtitles: [...edit.subtitles, { id: `new-${Date.now()}`, start, end: Math.min(duration, start + 2), text: "" }] });
              }}><Plus size={15} /> Tambah Baris Subtitle</button>
              <div className="mt-5 border-t border-slate-800 pt-4">
                <label className="field-label" htmlFor="subtitle-style">Preset Gaya Subtitle</label>
                <select id="subtitle-style" className="field-input" value={edit.subtitleStyle} onChange={(event) => updateEdit({ subtitleStyle: event.target.value })}>
                  {subtitleOptions.map((option) => <option value={option.id} key={option.id}>{option.title}</option>)}
                </select>
                <div className="mt-4">
                  <label className="range-setting"><span><ZoomIn size={14} /> Ukuran Font <b>{edit.subtitleFontSize}px</b></span><input type="range" min="18" max="96" step="1" value={edit.subtitleFontSize} onChange={(event) => updateEdit({ subtitleFontSize: Number(event.target.value) })} /></label>
                </div>
                <label className="field-label mt-4" htmlFor="subtitle-position">Posisi Vertikal Subtitle</label>
                <select id="subtitle-position" className="field-input" value={edit.subtitlePosition} onChange={(event) => updateEdit({ subtitlePosition: event.target.value })}>
                  <option value="safeBottom">Bawah di atas Safe Zone</option><option value="middleBottom">Tengah Bawah</option>
                </select>
              </div>
              <div className="mt-4 flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950 px-3 py-2.5 text-xs text-slate-300">
                Tampilkan Safe Zone (TikTok / Shorts / Reels)
                <Toggle label="Tampilkan safe zone" checked={edit.showSafeZones} onChange={(showSafeZones) => updateEdit({ showSafeZones })} />
              </div>
            </aside>
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-5">
            <span className="flex items-center gap-1.5 text-xs text-slate-500"><ShieldCheck size={14} /> Setiap klip menyimpan konfigurasinya di localStorage.</span>
            <button className="primary-button" disabled={rendering} onClick={() => void startRender()}>
              {rendering ? <LoaderCircle size={16} className="animate-spin" /> : <Clapperboard size={16} />}
              {rendering ? "Sedang Merender..." : "Render MP4 9:16"}
            </button>
          </div>
          {render && (
            <div className="render-progress-card">
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="flex items-center gap-2 text-sm text-slate-200">
                  {render.status === "failed" ? <X size={16} className="text-rose-400" /> : render.status === "completed" ? <CheckCircle2 size={16} className="text-emerald-400" /> : <LoaderCircle size={16} className="animate-spin text-indigo-300" />}
                  {render.message}
                </span>
                <strong className="text-xs text-slate-400">{render.progress}%</strong>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-800"><div className={`h-full rounded-full transition-all ${render.status === "failed" ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${render.progress}%` }} /></div>
              {render.error && <p className="mt-2 text-xs text-rose-300">{render.error}</p>}
              {outputUrl && (
                <div className="mt-4 grid gap-3 sm:grid-cols-[180px_1fr]">
                  <video className="render-result-video" controls src={outputUrl} />
                  <div className="flex flex-col items-start justify-center gap-3">
                    <p className="text-sm font-semibold text-white">Hasil render siap dipratinjau.</p>
                    <a className="primary-button" href={`${outputUrl}?download=1`}><Download size={16} /> Download Hasil Render (.mp4)</a>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {pasteOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setPasteOpen(false)}>
          <section className="modal-panel paste-modal" role="dialog" aria-modal="true" aria-labelledby="paste-title">
            <div className="flex items-start justify-between gap-3 border-b border-slate-800 px-5 py-4">
              <div><h3 id="paste-title" className="font-semibold text-white">Tempel Teks Subtitle</h3><p className="mt-1 text-xs text-slate-500">Terima format SRT atau teks biasa (satu baris per cue).</p></div>
              <button className="icon-button" onClick={() => setPasteOpen(false)} aria-label="Tutup"><X size={17} /></button>
            </div>
            <div className="p-5">
              <textarea className="field-input min-h-52 resize-y font-mono text-xs leading-5" value={pasteText} onChange={(event) => setPasteText(event.target.value)} placeholder={"1\n00:00:00,000 --> 00:00:02,500\nContoh subtitle"} />
              <div className="mt-4 flex justify-end gap-2">
                <button className="secondary-button" onClick={() => setPasteOpen(false)}>Batal</button>
                <button className="primary-button" onClick={importSubtitles}><CheckCircle2 size={15} /> Muat Subtitle</button>
              </div>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export default StudioEditor;
