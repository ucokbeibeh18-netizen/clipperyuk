import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Clapperboard,
  Download,
  Film,
  LoaderCircle,
  Play,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  createDefaultStudioEdit,
  createRenderRequest,
  readStudioEdits,
  resolveStudioEdit,
} from "./studioState.js";

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const remainder = safe % 60;
  return hours
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function BatchMergeStudio({ onToast, onOpenClip, onStorageChange }) {
  const [clips, setClips] = useState([]);
  const [rendered, setRendered] = useState([]);
  const [savedEdits, setSavedEdits] = useState(readStudioEdits);
  const [selected, setSelected] = useState([]);
  const [filterMode, setFilterMode] = useState("all");
  const [keyword, setKeyword] = useState("");
  const [viewMode, setViewMode] = useState("batch");
  const [transition, setTransition] = useState("hardCut");
  const [titleMode, setTitleMode] = useState("individual");
  const [mainTitle, setMainTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const [activeRender, setActiveRender] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const cancelQueue = useRef(false);
  const clipsByKey = useMemo(() => new Map(clips.map((clip) => [clip.key, clip])), [clips]);
  const orderedClips = selected.map((key) => clipsByKey.get(key)).filter(Boolean);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const [clipResponse, renderedResponse] = await Promise.all([
        fetch("/api/studio/clips"),
        fetch("/api/rendered"),
      ]);
      const [clipData, renderedData] = await Promise.all([clipResponse.json(), renderedResponse.json()]);
      if (!clipResponse.ok) throw new Error(clipData.error || "Daftar klip tidak dapat dimuat.");
      if (!renderedResponse.ok) throw new Error(renderedData.error || "Galeri hasil render tidak dapat dimuat.");
      setClips(clipData.clips);
      setRendered(renderedData.rendered);
      setSavedEdits(readStudioEdits());
    } catch (error) {
      onToast(error.message, "error");
    } finally {
      setRefreshing(false);
    }
  }, [onToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const filteredClips = useMemo(() => clips.filter((clip) => {
    const customized = Object.hasOwn(savedEdits, clip.key);
    if (filterMode === "score" && Number(clip.viralScore) <= 85) return false;
    if (filterMode === "edited" && !customized) return false;
    return `${clip.title} ${clip.transcriptSnippet}`.toLowerCase().includes(keyword.toLowerCase());
  }), [clips, filterMode, keyword, savedEdits]);

  const selectedDuration = orderedClips.reduce((total, clip) => {
    const edit = resolveStudioEdit(clip, savedEdits[clip.key] || createDefaultStudioEdit(clip));
    return total + Math.max(0, Number(edit.trimEnd) - Number(edit.trimStart));
  }, 0);

  function toggleSelected(key) {
    setSelected((current) => current.includes(key) ? current.filter((item) => item !== key) : [...current, key]);
  }

  function selectVisible() {
    setSelected((current) => [...new Set([...current, ...filteredClips.map((clip) => clip.key)])]);
  }

  function moveSequence(index, offset) {
    const destination = index + offset;
    if (destination < 0 || destination >= selected.length) return;
    setSelected((current) => {
      const next = [...current];
      [next[index], next[destination]] = [next[destination], next[index]];
      return next;
    });
  }

  async function waitForRender(renderId, queueIndex, count) {
    for (;;) {
      const response = await fetch(`/api/renders/${encodeURIComponent(renderId)}`);
      const status = await response.json();
      if (!response.ok) throw new Error(status.error || "Status render tidak dapat dimuat.");
      setActiveRender(status);
      setProgress({
        message: `Merender klip ${queueIndex + 1} dari ${count}... ${status.progress || 0}%`,
        value: ((queueIndex + (Number(status.progress) || 0) / 100) / count) * 100,
      });
      if (status.status === "completed") return status;
      if (status.status === "failed") throw new Error(status.error || status.message || "Render klip gagal.");
      await new Promise((resolve) => window.setTimeout(resolve, 800));
    }
  }

  async function startBatchRender() {
    const queue = orderedClips.length > 0 ? orderedClips : clips.filter((clip) => selected.includes(clip.key));
    if (!queue.length || busy) return;
    cancelQueue.current = false;
    setBusy(true);
    setActiveRender(null);
    let completed = 0;
    const failures = [];
    try {
      for (let index = 0; index < queue.length; index += 1) {
        if (cancelQueue.current) break;
        const clip = queue[index];
        setProgress({ message: `Menyiapkan klip ${index + 1} dari ${queue.length}...`, value: (index / queue.length) * 100 });
        const edit = resolveStudioEdit(clip, savedEdits[clip.key] || createDefaultStudioEdit(clip));
        const response = await fetch("/api/render-clip", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(createRenderRequest(clip, edit)),
        });
        const result = await response.json();
        if (!response.ok) {
          failures.push(`${clip.title}: ${result.error || "Render tidak dapat dimulai."}`);
          continue;
        }
        try {
          await waitForRender(result.render.id, index, queue.length);
          completed += 1;
        } catch (error) {
          failures.push(`${clip.title}: ${error.message}`);
        }
      }
      await refresh();
      await onStorageChange();
      if (failures.length) onToast(`${completed} render berhasil; ${failures.length} gagal. ${failures[0]}`, "error");
      else if (cancelQueue.current) onToast(`Antrean dibatalkan. ${completed} klip selesai dirender.`);
      else onToast(`${completed} klip selesai dirender.`);
    } catch (error) {
      onToast(error.message, "error");
    } finally {
      setBusy(false);
      setProgress(null);
      setActiveRender(null);
    }
  }

  async function startMerge() {
    if (orderedClips.length < 2 || busy) return;
    if (titleMode === "main" && !mainTitle.trim()) {
      onToast("Masukkan judul utama kompilasi.", "error");
      return;
    }
    setBusy(true);
    setActiveRender(null);
    setProgress({ message: "Mengirim antrean merge ke server...", value: 0 });
    try {
      const mergeClips = orderedClips.map((clip) => {
        const edit = resolveStudioEdit(clip, savedEdits[clip.key] || createDefaultStudioEdit(clip));
        const request = createRenderRequest(clip, edit);
        if (titleMode === "main") request.title = { ...request.title, enabled: false };
        return request;
      });
      const response = await fetch("/api/merge-clips", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clips: mergeClips,
          transition,
          titleMode,
          mainTitle: { enabled: true, text: mainTitle, preset: "viral", position: "top", fontSize: 64 },
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Merge tidak dapat dimulai.");
      for (;;) {
        const statusResponse = await fetch(`/api/merges/${encodeURIComponent(result.merge.id)}`);
        const status = await statusResponse.json();
        if (!statusResponse.ok) throw new Error(status.error || "Status merge tidak dapat dimuat.");
        setActiveRender(status);
        setProgress({ message: status.message, value: status.progress });
        if (status.status === "completed") break;
        if (status.status === "failed") throw new Error(status.error || status.message || "Merge gagal.");
        await new Promise((resolve) => window.setTimeout(resolve, 800));
      }
      await refresh();
      await onStorageChange();
      onToast("Kompilasi berhasil dibuat dan siap diunduh.");
    } catch (error) {
      onToast(error.message, "error");
    } finally {
      setBusy(false);
      setProgress(null);
      setActiveRender(null);
    }
  }

  async function deleteRendered(fileName) {
    if (!window.confirm(`Hapus hasil ${fileName}?`)) return;
    try {
      const response = await fetch(`/api/rendered/${encodeURIComponent(fileName)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "File render tidak dapat dihapus.");
      setRendered((current) => current.filter((item) => item.fileName !== fileName));
      await onStorageChange();
      onToast("File render dihapus.");
    } catch (error) {
      onToast(error.message, "error");
    }
  }

  return (
    <div className="space-y-6">
      <section className="panel">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300"><span className="step-number">3</span> Batch & Merge Studio</div>
            <h2 className="text-lg font-semibold text-white">Produksi klip dalam antrean</h2>
            <p className="mt-1 text-xs text-slate-500">Render berjalan satu per satu agar beban CPU Codespaces tetap terkendali.</p>
          </div>
          <button className="secondary-button" onClick={() => void refresh()} disabled={refreshing || busy}>
            {refreshing ? <LoaderCircle className="animate-spin" size={15} /> : <RefreshCw size={15} />} Muat Ulang
          </button>
        </div>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="batch-tabs" role="tablist" aria-label="Mode produksi">
            <button type="button" className={`main-tab ${viewMode === "batch" ? "active" : ""}`} onClick={() => setViewMode("batch")}>Batch Render</button>
            <button type="button" className={`main-tab ${viewMode === "merge" ? "active" : ""}`} onClick={() => setViewMode("merge")}>Mode Gabung Klip</button>
          </div>
          {viewMode === "batch" ? (
            <div className="flex flex-wrap gap-2">
              <button className="secondary-button text-xs" onClick={selectVisible} disabled={busy}>Pilih Semua yang Tampil</button>
              <button className="secondary-button text-xs" onClick={() => setSelected([])} disabled={busy}>Batal Pilih</button>
              <button className="primary-button text-xs" onClick={() => void startBatchRender()} disabled={!selected.length || busy}>
                {busy ? <LoaderCircle className="animate-spin" size={15} /> : <Clapperboard size={15} />}
                Batch Render Klip Terpilih ({selected.length})
              </button>
            </div>
          ) : (
            <button className="primary-button text-xs" onClick={() => void startMerge()} disabled={orderedClips.length < 2 || busy}>
              {busy ? <LoaderCircle className="animate-spin" size={15} /> : <Film size={15} />}
              Gabungkan {orderedClips.length} Klip
            </button>
          )}
        </div>

        {viewMode === "batch" ? (
          <>
            <div className="mb-4 grid gap-3 md:grid-cols-[190px_1fr]">
              <select className="field-input" aria-label="Filter klip" value={filterMode} onChange={(event) => setFilterMode(event.target.value)}>
                <option value="all">Semua Klip</option><option value="score">Skor &gt; 85</option><option value="edited">Sudah Diedit</option>
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-3 text-slate-500" size={15} />
                <input className="field-input pl-9" placeholder="Cari judul atau transkrip..." value={keyword} onChange={(event) => setKeyword(event.target.value)} />
              </div>
            </div>
            {!filteredClips.length ? (
              <div className="empty-state"><Film size={22} /><p>Belum ada klip hasil ekstraksi yang sesuai.</p></div>
            ) : (
              <div className="batch-clip-grid">
                {filteredClips.map((clip) => {
                  const edited = Object.hasOwn(savedEdits, clip.key);
                  const edit = resolveStudioEdit(clip, savedEdits[clip.key] || createDefaultStudioEdit(clip));
                  return (
                    <article className={`batch-clip-card ${selected.includes(clip.key) ? "selected" : ""}`} key={clip.key}>
                      <div className="flex items-start gap-3">
                        <input type="checkbox" className="mt-1 h-4 w-4 accent-indigo-500" aria-label={`Pilih ${clip.title}`} checked={selected.includes(clip.key)} disabled={busy} onChange={() => toggleSelected(clip.key)} />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className={`score-badge ${clip.viralScore >= 85 ? "high" : clip.viralScore >= 60 ? "medium" : "low"}`}>{clip.viralScore || 0}</span>
                            <span className={`config-badge ${edited ? "custom" : ""}`}>{edited ? "Dikustomisasi" : "Default"}</span>
                          </div>
                          <h3 className="mt-2 line-clamp-2 text-sm font-semibold text-white">{clip.title}</h3>
                          <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-500">{clip.transcriptSnippet || "Tidak ada potongan transkrip."}</p>
                          <p className="mt-2 text-[11px] text-slate-400">{edited ? `${edit.layout} · ${edit.title.enabled ? "judul aktif" : "tanpa judul"} · ${edit.subtitleEnabled ? `${edit.subtitles.length} subtitle` : "tanpa subtitle"}` : "Full portrait · judul dan subtitle default"}</p>
                          <button className="secondary-button mt-3 text-xs" onClick={() => onOpenClip(clip)} disabled={busy}><Film size={14} /> Edit di Studio</button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div className="merge-builder">
            <div className="merge-builder-options">
              <label className="field-label">Transisi
                <select className="field-input mt-1.5" value={transition} onChange={(event) => setTransition(event.target.value)} disabled={busy}>
                  <option value="hardCut">Potong langsung (hard cut)</option><option value="crossfade">Crossfade 0,5 detik</option>
                </select>
              </label>
              <label className="field-label">Judul kompilasi
                <select className="field-input mt-1.5" value={titleMode} onChange={(event) => setTitleMode(event.target.value)} disabled={busy}>
                  <option value="individual">Gunakan judul masing-masing klip</option><option value="main">Satu judul utama sepanjang video</option>
                </select>
              </label>
              {titleMode === "main" && <label className="field-label">Judul utama<input className="field-input mt-1.5" maxLength={500} value={mainTitle} onChange={(event) => setMainTitle(event.target.value)} placeholder="Tulis judul kompilasi" disabled={busy} /></label>}
            </div>
            <div className="mt-5 grid gap-5 lg:grid-cols-2">
              <div>
                <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-white">Tambahkan klip ke sequence</h3><span className="text-xs text-slate-500">{clips.length} tersedia</span></div>
                <div className="merge-available-list">
                  {clips.map((clip) => (
                    <label className="merge-available-item" key={clip.key}>
                      <input type="checkbox" className="h-4 w-4 accent-indigo-500" checked={selected.includes(clip.key)} disabled={busy} onChange={() => toggleSelected(clip.key)} />
                      <span className="min-w-0 flex-1 truncate text-xs text-slate-200">{clip.title}</span>
                      <span className="text-[10px] text-slate-500">{formatDuration(clip.durationSeconds)}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-white">Sequence Builder</h3>
                  <span className="text-xs text-slate-400">{orderedClips.length} klip · {formatDuration(selectedDuration)} total</span>
                </div>
                <div className="merge-sequence-list">
                  {orderedClips.length < 2 && <p className="p-4 text-xs text-slate-500">Pilih minimal dua klip. Urutan di sini menentukan urutan video gabungan.</p>}
                  {orderedClips.map((clip, index) => (
                    <div className="merge-sequence-item" key={clip.key}>
                      <span className="sequence-number">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-xs text-slate-200">{clip.title}</span>
                      <span className="text-[10px] text-slate-500">{formatDuration(clip.durationSeconds)}</span>
                      <button className="icon-button sequence-control" aria-label={`Naikkan ${clip.title}`} onClick={() => moveSequence(index, -1)} disabled={index === 0 || busy}><ArrowUp size={14} /></button>
                      <button className="icon-button sequence-control" aria-label={`Turunkan ${clip.title}`} onClick={() => moveSequence(index, 1)} disabled={index === orderedClips.length - 1 || busy}><ArrowDown size={14} /></button>
                      <button className="icon-button sequence-control danger-button" aria-label={`Hapus ${clip.title} dari sequence`} onClick={() => toggleSelected(clip.key)} disabled={busy}><X size={14} /></button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {busy && progress && (
          <div className="render-progress-card">
            <div className="mb-2 flex items-center justify-between gap-3 text-xs text-slate-300">
              <span className="flex items-center gap-2"><LoaderCircle className="animate-spin text-indigo-300" size={15} />{progress.message}</span>
              <strong className="tabular-nums">{Math.round(progress.value)}%</strong>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-800"><div className="h-full rounded-full bg-indigo-500 transition-all" style={{ width: `${progress.value}%` }} /></div>
            {activeRender?.status === "rendering" && viewMode === "batch" && <p className="mt-2 text-[11px] text-slate-500">Render yang sedang berjalan akan diselesaikan sebelum antrean dibatalkan.</p>}
            {viewMode === "batch" && <button className="secondary-button mt-3 text-xs" onClick={() => { cancelQueue.current = true; }}><X size={14} /> Batalkan Antrean</button>}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-lg font-semibold text-white">Galeri Hasil Render</h2><p className="mt-1 text-xs text-slate-500">File tersedia di workspace/rendered.</p></div>
          <button className="secondary-button text-xs" onClick={() => void refresh()} disabled={refreshing}><RefreshCw size={14} /> Perbarui Galeri</button>
        </div>
        {!rendered.length ? (
          <div className="empty-state"><Film size={22} /><p>Belum ada file render.</p></div>
        ) : (
          <div className="render-gallery">
            {rendered.map((item) => (
              <article className="render-gallery-card" key={item.fileName}>
                <video className="render-result-video" src={item.previewUrl} controls preload="metadata" />
                <div className="mt-3 flex items-start justify-between gap-3">
                  <div className="min-w-0"><h3 className="truncate text-sm font-semibold text-white">{item.title}</h3><p className="mt-1 text-[11px] text-slate-500">{item.type === "merge" ? "Kompilasi" : "Render klip"} · {formatDuration(item.durationSeconds)} · {formatBytes(item.size)}</p></div>
                  <span className="text-[10px] text-slate-600">{new Date(item.modifiedAt).toLocaleDateString("id-ID")}</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <a className="secondary-button text-xs" href={item.previewUrl} target="_blank" rel="noreferrer"><Play size={14} /> Putar Preview</a>
                  <a className="secondary-button text-xs" href={item.downloadUrl}><Download size={14} /> Download MP4</a>
                  <button className="icon-button danger-button" aria-label={`Hapus ${item.fileName}`} onClick={() => void deleteRendered(item.fileName)} disabled={busy}><Trash2 size={15} /></button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default BatchMergeStudio;
