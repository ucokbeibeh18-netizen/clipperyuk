import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Clapperboard,
  Clock3,
  CloudDownload,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileVideo2,
  Filter,
  FolderOpen,
  HardDrive,
  KeyRound,
  LayoutTemplate,
  LoaderCircle,
  LockKeyhole,
  Layers3,
  Play,
  Plus,
  Search,
  Settings2,
  Sparkles,
  Trash2,
  Upload,
  Video,
  X,
} from "lucide-react";
import StudioEditor from "./StudioEditor.jsx";
import BatchMergeStudio from "./BatchMergeStudio.jsx";
import { readStudioEdits } from "./studioState.js";

const defaultProfile = {
  name: "OpenRouter Akun 1",
  baseUrl: "https://openrouter.ai",
  apiKey: "",
  modelId: "google/gemini-2.5-flash",
};
const defaultSettings = { profiles: [], currentId: null, draft: defaultProfile };
const settingsKey = "clipper-yuk-api-settings";

function readSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(settingsKey) || "null");
    if (!stored || typeof stored !== "object") return defaultSettings;
    return {
      profiles: Array.isArray(stored.profiles) ? stored.profiles : [],
      currentId: stored.currentId || null,
      draft: { ...defaultProfile, ...(stored.draft || {}) },
    };
  } catch {
    return defaultSettings;
  }
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / (1024 ** index)).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

function displayTime(timestamp) {
  return String(timestamp || "00:00:00");
}

function timeToSeconds(timestamp) {
  const parts = String(timestamp || "00:00:00").split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return 0;
  return parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
}

function App() {
  const [page, setPage] = useState("input");
  const [studioEntry, setStudioEntry] = useState(null);
  const [studioRefreshKey, setStudioRefreshKey] = useState(0);
  const [settings, setSettings] = useState(readSettings);
  const [apiStatus, setApiStatus] = useState(null);
  const [showKey, setShowKey] = useState(false);
  const [sourceTab, setSourceTab] = useState("youtube");
  const [youtubeUrl, setYoutubeUrl] = useState("");
  const [videoFile, setVideoFile] = useState(null);
  const [subtitleFile, setSubtitleFile] = useState(null);
  const [targetCount, setTargetCount] = useState(4);
  const [durationRange, setDurationRange] = useState("30-60");
  const [jobId, setJobId] = useState(null);
  const [job, setJob] = useState(null);
  const [storage, setStorage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [minimumScore, setMinimumScore] = useState(0);
  const [keyword, setKeyword] = useState("");
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [toast, setToast] = useState(null);
  const eventSourceRef = useRef(null);
  const notifiedJobEventsRef = useRef(new Set());

  const activeProfile = settings.profiles.find((profile) => profile.id === settings.currentId);
  const isGitHubPages = import.meta.env.PROD && window.location.hostname.endsWith(".github.io");
  const profile = settings.draft;
  const recommendations = job?.recommendations || [];
  const filteredClips = useMemo(() => recommendations.filter((clip) => (
    Number(clip.viralScore) >= Number(minimumScore)
    && `${clip.title} ${clip.reason} ${clip.transcriptSnippet}`.toLowerCase().includes(keyword.toLowerCase())
  )), [recommendations, minimumScore, keyword]);
  const selectedClips = recommendations.filter((clip) => selectedIds.has(clip.id));

  const showToast = useCallback((message, type = "success") => {
    setToast({ message, type });
    window.setTimeout(() => setToast(null), 4200);
  }, []);

  const persistSettings = useCallback((nextSettings) => {
    setSettings(nextSettings);
    try {
      localStorage.setItem(settingsKey, JSON.stringify(nextSettings));
    } catch {
      showToast("Pengaturan tidak dapat disimpan di localStorage browser.", "error");
    }
  }, [showToast]);

  const refreshStorage = useCallback(async () => {
    try {
      const response = await fetch("/api/storage");
      if (!response.ok) throw new Error("Gagal membaca kapasitas penyimpanan.");
      setStorage(await response.json());
    } catch (error) {
      showToast(error.message, "error");
    }
  }, [showToast]);

  useEffect(() => {
    void refreshStorage();
    const timer = window.setInterval(() => void refreshStorage(), 15_000);
    return () => window.clearInterval(timer);
  }, [refreshStorage]);

  useEffect(() => {
    if (!jobId) return undefined;
    const events = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
    eventSourceRef.current = events;
    events.addEventListener("progress", (event) => {
      const progress = JSON.parse(event.data);
      setJob((current) => current ? { ...current, ...progress } : current);
    });
    events.addEventListener("snapshot", (event) => {
      const snapshot = JSON.parse(event.data);
      setJob(snapshot);
      if (snapshot.status === "completed" || snapshot.status === "failed") {
        setBusy(false);
        void refreshStorage();
      }
    });
    events.onerror = () => {
      if (events.readyState === EventSource.CLOSED) {
        showToast("Koneksi progress terputus. Muat ulang halaman untuk melihat status terakhir.", "error");
      }
    };
    return () => {
      events.close();
      eventSourceRef.current = null;
    };
  }, [jobId, refreshStorage, showToast]);

  useEffect(() => {
    if (!job || !["completed", "failed"].includes(job.status)) return;
    const message = job.message || "";
    if (!job.error && !message.startsWith("Analisis selesai.") && !message.includes("klip berhasil diekstrak")) return;
    const key = `${job.id}:${job.status}:${message}`;
    if (notifiedJobEventsRef.current.has(key)) return;
    notifiedJobEventsRef.current.add(key);
    showToast(job.status === "failed" ? job.error || message : message, job.status === "failed" ? "error" : "success");
  }, [job, showToast]);

  function updateDraft(field, value) {
    const next = { ...settings, draft: { ...settings.draft, [field]: value } };
    if (settings.currentId) {
      next.profiles = settings.profiles.map((item) => item.id === settings.currentId
        ? { ...item, [field]: value }
        : item);
    }
    persistSettings(next);
  }

  function createProfile() {
    const next = {
      ...settings,
      currentId: null,
      draft: { ...defaultProfile, name: `Profil Baru ${settings.profiles.length + 1}`, apiKey: "" },
    };
    persistSettings(next);
    setApiStatus(null);
  }

  function saveProfile() {
    const name = profile.name.trim();
    if (!name || !profile.baseUrl.trim() || !profile.modelId.trim()) {
      setApiStatus({ type: "error", message: "Nama profil, Base URL, dan Model ID wajib diisi." });
      return;
    }
    const id = settings.currentId || crypto.randomUUID();
    const saved = { ...profile, name, id };
    const profiles = settings.profiles.some((item) => item.id === id)
      ? settings.profiles.map((item) => item.id === id ? saved : item)
      : [...settings.profiles, saved];
    persistSettings({ profiles, currentId: id, draft: saved });
    setApiStatus({ type: "success", message: "Profil API tersimpan di browser ini." });
  }

  function loadProfile(id) {
    const selected = settings.profiles.find((item) => item.id === id);
    if (!selected) return;
    persistSettings({ ...settings, currentId: id, draft: { ...selected } });
    setApiStatus({ type: "success", message: `Profil "${selected.name}" dimuat.` });
  }

  function deleteProfile() {
    const id = settings.currentId;
    if (!id) {
      setApiStatus({ type: "error", message: "Simpan atau muat profil terlebih dahulu untuk menghapusnya." });
      return;
    }
    const profiles = settings.profiles.filter((item) => item.id !== id);
    persistSettings({
      profiles,
      currentId: null,
      draft: { ...defaultProfile, name: profile.name, apiKey: "" },
    });
    setApiStatus({ type: "success", message: "Profil berhasil dihapus." });
  }

  async function testConnection() {
    setApiStatus({ type: "loading", message: "Menguji koneksi API..." });
    try {
      const response = await fetch("/api/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: profile.baseUrl, apiKey: profile.apiKey, modelId: profile.modelId }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Koneksi gagal.");
      setApiStatus({ type: "success", message: result.message });
    } catch (error) {
      setApiStatus({ type: "error", message: error.message });
    }
  }

  function getCurrentConfig() {
    const current = settings.draft;
    if (!current.baseUrl.trim() || !current.apiKey.trim() || !current.modelId.trim()) {
      throw new Error("Lengkapi Base URL, API Key, dan Model ID pada API Settings.");
    }
    return { baseUrl: current.baseUrl.trim(), apiKey: current.apiKey.trim(), modelId: current.modelId.trim() };
  }

  async function startAnalysis(event) {
    event.preventDefault();
    let config;
    try {
      config = getCurrentConfig();
    } catch (error) {
      showToast(error.message, "error");
      setPage("settings");
      return;
    }
    if (sourceTab === "youtube" && !youtubeUrl.trim()) {
      showToast("Masukkan link YouTube terlebih dahulu.", "error");
      return;
    }
    if (sourceTab === "upload" && !videoFile) {
      showToast("Pilih file MP4 atau MKV terlebih dahulu.", "error");
      return;
    }
    if (busy) return;
    setBusy(true);
    setJob(null);
    setSelectedIds(new Set());
    try {
      let response;
      if (sourceTab === "youtube") {
        response = await fetch("/api/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceType: "youtube",
            url: youtubeUrl.trim(),
            config,
            targetCount: Number(targetCount),
            durationRange,
          }),
        });
      } else {
        const formData = new FormData();
        formData.append("video", videoFile);
        if (subtitleFile) formData.append("subtitle", subtitleFile);
        formData.append("config", JSON.stringify(config));
        formData.append("targetCount", String(targetCount));
        formData.append("durationRange", durationRange);
        response = await fetch("/api/jobs/upload", { method: "POST", body: formData });
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Tidak dapat memulai analisis.");
      setJobId(result.jobId);
      setJob({ id: result.jobId, status: "queued", progress: 0, message: "Menyiapkan pekerjaan...", recommendations: [], logs: [] });
      showToast("Proses video dimulai.");
    } catch (error) {
      setBusy(false);
      showToast(error.message, "error");
    }
  }

  function toggleClip(id) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function selectViralClips() {
    setSelectedIds(new Set(recommendations.filter((clip) => clip.viralScore > 80).map((clip) => clip.id)));
  }

  function openClipInStudio(clip) {
    if (!clip.fileName || (!clip.key && !jobId)) {
      showToast("File klip belum tersedia untuk Studio.", "error");
      return;
    }
    const clipJobId = clip.jobId || jobId;
    setStudioEntry({
      key: clip.key || `${clipJobId}/${clip.fileName}`,
      jobId: clipJobId,
      fileName: clip.fileName,
      title: clip.title,
      titleText: clip.title,
      transcriptSnippet: clip.transcriptSnippet || "",
      subtitleCues: clip.subtitleCues || [],
      viralScore: clip.viralScore || 0,
      reason: clip.reason || "",
      durationSeconds: clip.durationSeconds || Math.max(0.1, timeToSeconds(clip.endTime) - timeToSeconds(clip.startTime)),
      size: clip.size || job?.extracted?.find((item) => item.id === clip.id)?.size || 0,
    });
    setPage("studio");
  }

  async function extractSelected() {
    if (!jobId || selectedIds.size === 0) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/extract`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clipIds: [...selectedIds] }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Ekstraksi klip gagal dimulai.");
      showToast(`${result.count} klip masuk antrean ekstraksi.`);
    } catch (error) {
      setBusy(false);
      showToast(error.message, "error");
    }
  }

  async function clearSources() {
    if (!window.confirm("Hapus semua video sumber mentah yang masih tersimpan? Klip hasil ekstraksi tidak akan dihapus.")) return;
    try {
      const response = await fetch("/api/storage/sources", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Gagal menghapus video sumber.");
      showToast(`${result.deleted} video sumber berhasil dihapus.`);
      await refreshStorage();
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  async function clearCache() {
    if (!window.confirm("Bersihkan semua video, klip, dan cache di workspace? Tindakan ini tidak dapat dibatalkan.")) return;
    try {
      const response = await fetch("/api/storage/cache", { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Gagal membersihkan cache.");
      setJob(null);
      setJobId(null);
      setStudioEntry(null);
      setStudioRefreshKey((value) => value + 1);
      setSelectedIds(new Set());
      setBusy(false);
      showToast("Semua cache workspace berhasil dibersihkan.");
      await refreshStorage();
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  const settingsContent = (
      <section className="panel settings-page" aria-labelledby="settings-title">
        <div className="mb-5 flex items-start justify-between gap-4 border-b border-slate-800 pb-5">
          <div>
            <div className="mb-2 inline-flex rounded-xl bg-indigo-500/10 p-2 text-indigo-300"><Settings2 size={19} /></div>
            <h2 id="settings-title" className="text-xl font-semibold text-white">API Settings</h2>
            <p className="mt-1 text-sm text-slate-400">Kelola profil endpoint dan model AI Anda.</p>
          </div>
        </div>
        <div className="space-y-5">
          <div>
            <label className="field-label" htmlFor="saved-profile">Profil tersimpan</label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <select
                  id="saved-profile"
                  className="field-input appearance-none pr-10"
                  value={settings.currentId || ""}
                  onChange={(event) => loadProfile(event.target.value)}
                >
                  <option value="">Pilih profil...</option>
                  {settings.profiles.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
                </select>
                <ChevronDown className="pointer-events-none absolute right-3 top-3 text-slate-500" size={16} />
              </div>
              <button onClick={createProfile} className="secondary-button whitespace-nowrap"><Plus size={16} /> Baru</button>
              <button onClick={deleteProfile} className="icon-button danger-button" aria-label="Hapus profil"><Trash2 size={17} /></button>
            </div>
          </div>
          <div>
            <label className="field-label" htmlFor="profile-name">Nama profil</label>
            <input id="profile-name" className="field-input" value={profile.name} onChange={(event) => updateDraft("name", event.target.value)} placeholder="OpenRouter Akun 1" />
          </div>
          <div>
            <label className="field-label" htmlFor="base-url">Base URL / Endpoint</label>
            <input id="base-url" className="field-input" value={profile.baseUrl} onChange={(event) => updateDraft("baseUrl", event.target.value)} placeholder="https://openrouter.ai" />
            <p className="mt-1.5 text-xs text-slate-500">Endpoint OpenAI-compatible. OpenRouter menggunakan https://openrouter.ai.</p>
          </div>
          <div>
            <label className="field-label" htmlFor="api-key">API Key</label>
            <div className="relative">
              <KeyRound className="pointer-events-none absolute left-3 top-3 text-slate-500" size={17} />
              <input id="api-key" className="field-input pl-10 pr-12" type={showKey ? "text" : "password"} autoComplete="new-password" value={profile.apiKey} onChange={(event) => updateDraft("apiKey", event.target.value)} placeholder="sk-..." />
              <button className="absolute right-2 top-2 rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white" type="button" onClick={() => setShowKey((value) => !value)} aria-label={showKey ? "Sembunyikan API key" : "Tampilkan API key"}>
                {showKey ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            <p className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500"><LockKeyhole size={13} /> Disimpan lokal di browser dan tidak dicatat oleh server.</p>
          </div>
          <div>
            <label className="field-label" htmlFor="model-id">Model ID</label>
            <input id="model-id" className="field-input" list="model-suggestions" value={profile.modelId} onChange={(event) => updateDraft("modelId", event.target.value)} placeholder="provider/model-name" />
            <datalist id="model-suggestions">
              <option value="google/gemini-2.5-flash" />
              <option value="deepseek/deepseek-chat" />
            </datalist>
            <div className="mt-2 flex flex-wrap gap-2">
              {["google/gemini-2.5-flash", "deepseek/deepseek-chat"].map((model) => (
                <button key={model} className="suggestion-chip" onClick={() => updateDraft("modelId", model)}>{model}</button>
              ))}
            </div>
          </div>
          {apiStatus && (
            <div className={`status-message ${apiStatus.type}`} role="status">
              {apiStatus.type === "loading" ? <LoaderCircle className="animate-spin" size={16} /> : apiStatus.type === "success" ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
              <span>{apiStatus.message}</span>
            </div>
          )}
        </div>
        <div className="mt-5 flex flex-col-reverse gap-2 border-t border-slate-800 pt-5 sm:flex-row sm:justify-between">
          <button className="secondary-button" onClick={testConnection} disabled={apiStatus?.type === "loading"}>
            {apiStatus?.type === "loading" ? <LoaderCircle className="animate-spin" size={16} /> : <CircleHelp size={16} />}
            Test Connection
          </button>
          <div className="flex gap-2">
            <button className="primary-button flex-1 sm:flex-none" onClick={saveProfile}><Check size={16} /> Simpan Profil</button>
          </div>
        </div>
      </section>
  );

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <div className="app-shell">
        <aside className="app-sidebar">
          <a className="app-brand" href="/" aria-label="Clipper Yuk beranda">
            <span className="brand-mark"><Clapperboard size={23} strokeWidth={2.2} /></span>
            <span>
              <span className="block text-lg font-bold tracking-tight text-white">Clipper Yuk</span>
              <span className="block text-xs text-slate-500">AI video clip studio</span>
            </span>
          </a>
          <nav className="app-navigation" aria-label="Navigasi utama">
            <button className={`app-nav-item ${page === "input" ? "active" : ""}`} onClick={() => setPage("input")}><Clapperboard size={17} /> <span>1. Input & AI Finder</span></button>
            <button className={`app-nav-item ${page === "studio" ? "active" : ""}`} onClick={() => setPage("studio")}><LayoutTemplate size={17} /> <span>2. Studio Editor 9:16</span></button>
            <button className={`app-nav-item ${page === "batch" ? "active" : ""}`} onClick={() => setPage("batch")}><Layers3 size={17} /> <span>3. Batch & Merge</span></button>
            <button className={`app-nav-item ${page === "settings" ? "active" : ""}`} onClick={() => { setPage("settings"); setApiStatus(null); }}><Settings2 size={17} /> <span>4. API & Storage</span></button>
          </nav>
          <div className="sidebar-profile">
            <span className={`h-2 w-2 rounded-full ${activeProfile?.apiKey ? "bg-emerald-400" : "bg-amber-400"}`} />
            <span className="truncate">{activeProfile?.name || "API belum dikonfigurasi"}</span>
          </div>
        </aside>
        <div className="app-main">
        <div className="app-content">
        <header className="page-header">
          <div>
            <p className="eyebrow">{page === "input" ? "VIDEO PANJANG, KLIP PILIHAN" : page === "studio" ? "EDITOR VISUAL VERTIKAL" : page === "batch" ? "PRODUKSI MASSAL" : "PREFERENSI & PENYIMPANAN"}</p>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-white">{page === "input" ? "Input & AI Finder" : page === "studio" ? "Studio Editor 9:16" : page === "batch" ? "Batch & Merge Studio" : "API Settings & Storage"}</h1>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden items-center gap-2 rounded-full border border-slate-800 bg-slate-900 px-3 py-2 text-xs text-slate-400 sm:flex">
              <span className={`h-1.5 w-1.5 rounded-full ${activeProfile?.apiKey ? "bg-emerald-400" : "bg-amber-400"}`} />
              {activeProfile?.name || "API belum dikonfigurasi"}
            </div>
            <button className="secondary-button" onClick={() => { setPage("settings"); setApiStatus(null); }}><Settings2 size={16} /> API Settings</button>
          </div>
        </header>

        {page === "input" && (
        <section className="hero-panel mb-6 overflow-hidden rounded-3xl border border-slate-800/80 bg-slate-900 px-5 py-7 sm:px-8 sm:py-9">
          <div className="hero-glow" />
          <div className="relative z-10 max-w-2xl">
            <span className="eyebrow"><Sparkles size={14} /> VIDEO PANJANG, KLIP PILIHAN</span>
            <h2 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-4xl">Temukan momen terbaik.<br /><span className="gradient-text">Potong klip lebih cepat.</span></h2>
            <p className="mt-3 max-w-xl text-sm leading-6 text-slate-400 sm:text-base">Analisis transkrip video panjang per 30 menit, pilih momen paling menarik, lalu ekstrak dengan smart cut.</p>
          </div>
          <div className="relative z-10 mt-6 flex flex-wrap gap-2 text-xs">
            <span className="feature-pill"><Clock3 size={14} /> Analisis per 30 menit</span>
            <span className="feature-pill"><Video size={14} /> Smart cut tanpa re-encode</span>
            <span className="feature-pill"><LockKeyhole size={14} /> Kunci API tersimpan lokal</span>
          </div>
        </section>
        )}

        <div className="page-content">
        {isGitHubPages && (
          <div className="status-message loading mb-4" role="status">
            GitHub Pages hanya menyajikan antarmuka. Analisis, upload, render, dan penyimpanan membutuhkan backend Express/FFmpeg aktif; jalankan aplikasi lengkap melalui Codespaces dengan <code>npm run dev</code>.
          </div>
        )}
        {page === "settings" && (<section className="mb-6 grid gap-4 md:grid-cols-[1fr_auto]">
          <div className="panel flex flex-wrap items-center justify-between gap-5">
            <div className="flex items-center gap-3">
              <span className="panel-icon emerald-icon"><HardDrive size={19} /></span>
              <div>
                <h2 className="text-sm font-semibold text-white">Storage Manager</h2>
                <p className="mt-0.5 text-xs text-slate-500">Ruang terpakai di folder workspace</p>
              </div>
            </div>
            <div className="flex items-baseline gap-2">
              <span className="text-2xl font-semibold tracking-tight text-white">{formatBytes(storage?.total || 0)}</span>
              <span className="text-xs text-slate-500">total</span>
            </div>
            <div className="flex w-full flex-wrap gap-2 border-t border-slate-800 pt-4 sm:w-auto sm:border-0 sm:pt-0">
              <button className="secondary-button text-xs" onClick={clearSources} disabled={busy}><Trash2 size={15} /> Hapus Video Sumber Mentah</button>
              <button className="secondary-button text-xs text-rose-300 hover:text-rose-200" onClick={clearCache} disabled={busy}><Trash2 size={15} /> Bersihkan Semua Cache</button>
            </div>
            <div className="grid w-full grid-cols-2 gap-3 text-xs sm:grid-cols-5">
              <div className="storage-metric"><span>Unduhan</span><strong>{formatBytes(storage?.downloads || 0)}</strong></div>
              <div className="storage-metric"><span>Klip</span><strong>{formatBytes(storage?.clips || 0)}</strong></div>
              <div className="storage-metric"><span>Temp</span><strong>{formatBytes(storage?.temp || 0)}</strong></div>
              <div className="storage-metric"><span>Assets</span><strong>{formatBytes(storage?.assets || 0)}</strong></div>
              <div className="storage-metric"><span>Render</span><strong>{formatBytes(storage?.rendered || 0)}</strong></div>
            </div>
          </div>
          <div className="panel hidden min-w-48 flex-col justify-center md:flex">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-300"><FolderOpen size={15} className="text-indigo-300" /> Penyimpanan lokal</div>
            <p className="mt-2 text-xs leading-5 text-slate-500">File tetap di workspace Codespaces Anda. Hapus sumber untuk menghemat disk setelah klip selesai.</p>
          </div>
        </section>)}

        {page === "input" && (
          <>
        <section className="panel mb-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-indigo-300"><span className="step-number">1</span> Input & AI Clipper</div>
              <h2 className="text-lg font-semibold text-white">Mulai dari sumber video</h2>
            </div>
            <button className="text-xs text-indigo-300 hover:text-indigo-200" onClick={() => { setPage("settings"); setApiStatus(null); }}>Atur koneksi AI <ExternalLink size={13} className="ml-1 inline" /></button>
          </div>

          <div className="mb-5 flex w-fit rounded-xl border border-slate-800 bg-slate-950 p-1">
            <button onClick={() => setSourceTab("youtube")} className={`source-tab ${sourceTab === "youtube" ? "active" : ""}`}><Play size={15} /> Link YouTube</button>
            <button onClick={() => setSourceTab("upload")} className={`source-tab ${sourceTab === "upload" ? "active" : ""}`}><Upload size={15} /> Upload File</button>
          </div>

          <form onSubmit={startAnalysis}>
            {sourceTab === "youtube" ? (
              <div className="mb-5">
                <label className="field-label" htmlFor="youtube-url">Link YouTube</label>
                <div className="relative">
                  <Video className="pointer-events-none absolute left-3 top-3 text-slate-500" size={17} />
                  <input id="youtube-url" className="field-input pl-10" placeholder="https://www.youtube.com/watch?v=..." value={youtubeUrl} onChange={(event) => setYoutubeUrl(event.target.value)} />
                </div>
                <p className="mt-1.5 text-xs text-slate-500">Video diunduh hingga 720p. Subtitle Indonesia/Inggris akan dicari otomatis.</p>
              </div>
            ) : (
              <div className="mb-5 grid gap-4 md:grid-cols-2">
                <div>
                  <label className="field-label" htmlFor="video-upload">Video lokal (MP4 / MKV)</label>
                  <label htmlFor="video-upload" className="upload-zone">
                    <FileVideo2 size={22} className="text-indigo-300" />
                    <span className="font-medium text-slate-200">{videoFile?.name || "Pilih file video"}</span>
                    <span className="text-xs text-slate-500">{videoFile ? formatBytes(videoFile.size) : "Maksimal 5 GB"}</span>
                  </label>
                  <input id="video-upload" className="sr-only" type="file" accept=".mp4,.mkv,video/mp4,video/x-matroska" onChange={(event) => setVideoFile(event.target.files?.[0] || null)} />
                </div>
                <div>
                  <label className="field-label" htmlFor="subtitle-upload">Subtitle SRT <span className="font-normal text-slate-500">(opsional)</span></label>
                  <label htmlFor="subtitle-upload" className="upload-zone">
                    <Upload size={21} className="text-indigo-300" />
                    <span className="font-medium text-slate-200">{subtitleFile?.name || "Pilih file subtitle"}</span>
                    <span className="text-xs text-slate-500">{subtitleFile ? formatBytes(subtitleFile.size) : "Tanpa subtitle: coba transkripsi API"}</span>
                  </label>
                  <input id="subtitle-upload" className="sr-only" type="file" accept=".srt,application/x-subrip" onChange={(event) => setSubtitleFile(event.target.files?.[0] || null)} />
                </div>
              </div>
            )}

            <div className="mb-5 grid gap-4 sm:grid-cols-2">
              <div>
                <label className="field-label" htmlFor="target-count">Target Klip per 30 Menit</label>
                <div className="relative">
                  <input id="target-count" className="field-input pr-16" type="number" min="1" max="10" value={targetCount} onChange={(event) => setTargetCount(event.target.value)} />
                  <span className="pointer-events-none absolute right-3 top-3 text-xs text-slate-500">klip</span>
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="duration-range">Durasi Klip Ideal (detik)</label>
                <div className="relative">
                  <input id="duration-range" className="field-input pr-20" value={durationRange} onChange={(event) => setDurationRange(event.target.value)} placeholder="30-60" />
                  <span className="pointer-events-none absolute right-3 top-3 text-xs text-slate-500">min - maks</span>
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
              <p className="flex items-center gap-1.5 text-xs text-slate-500"><CircleHelp size={14} /> Klip dipilih berdasarkan transkrip bertimestamp dan skor AI.</p>
              <button type="submit" className="primary-button" disabled={busy}>
                {busy ? <LoaderCircle className="animate-spin" size={17} /> : <Sparkles size={17} />}
                {busy ? "Sedang diproses..." : "Mulai Analisis AI"}
              </button>
            </div>
          </form>

          {job && (
            <div className="mt-5 rounded-xl border border-slate-800 bg-slate-950/70 p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
                  {job.status === "failed" ? <AlertCircle size={16} className="text-rose-400" /> : job.status === "completed" ? <CheckCircle2 size={16} className="text-emerald-400" /> : <LoaderCircle size={16} className="animate-spin text-indigo-300" />}
                  {job.message}
                </div>
                <span className="text-xs font-medium tabular-nums text-slate-400">{job.progress || 0}%</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-slate-800">
                <div className={`h-full rounded-full transition-all duration-500 ${job.status === "failed" ? "bg-rose-500" : "bg-indigo-500"}`} style={{ width: `${job.progress || 0}%` }} />
              </div>
              {job.status === "failed" && <p className="mt-2 text-xs text-rose-300">{job.error || job.message}</p>}
              {!!job.logs?.length && <p className="mt-2 text-xs text-slate-600">{job.logs.at(-1)?.at ? new Date(job.logs.at(-1).at).toLocaleTimeString("id-ID") : ""} · {job.status}</p>}
            </div>
          )}
        </section>

        {(recommendations.length > 0 || job?.status === "completed") && (
          <section className="panel">
            <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
              <div>
                <div className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-300"><span className="step-number emerald-step">2</span> Rekomendasi AI</div>
                <h2 className="text-lg font-semibold text-white">{recommendations.length} momen menarik</h2>
                <p className="mt-1 text-xs text-slate-500">Pilih klip lalu ekstrak menggunakan FFmpeg smart cut.</p>
              </div>
              <button className="secondary-button text-xs" onClick={selectViralClips}><Sparkles size={15} /> Pilih Semua Skor &gt; 80</button>
            </div>
            <div className="mb-4 grid gap-3 sm:grid-cols-[190px_1fr]">
              <div className="relative">
                <Filter className="pointer-events-none absolute left-3 top-3 text-slate-500" size={15} />
                <input className="field-input pl-9" type="number" min="0" max="100" aria-label="Skor viralitas minimum" placeholder="Skor minimum" value={minimumScore} onChange={(event) => setMinimumScore(event.target.value)} />
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-3 text-slate-500" size={16} />
                <input className="field-input pl-10" aria-label="Cari rekomendasi" placeholder="Cari kata kunci, judul, atau transkrip..." value={keyword} onChange={(event) => setKeyword(event.target.value)} />
              </div>
            </div>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs text-slate-500">{filteredClips.length} dari {recommendations.length} klip ditampilkan</span>
              <button className="text-xs text-slate-400 hover:text-white" onClick={() => setSelectedIds(new Set(filteredClips.map((clip) => clip.id)))}>Pilih yang terlihat</button>
            </div>
            {filteredClips.length === 0 ? (
              <div className="empty-state"><Search size={22} /><p>Tidak ada klip yang cocok dengan filter.</p></div>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {filteredClips.map((clip) => (
                  <article className={`clip-card ${selectedIds.has(clip.id) ? "selected" : ""}`} key={clip.id}>
                    <div className="flex items-start gap-3">
                      <input className="mt-1 h-4 w-4 accent-indigo-500" aria-label={`Pilih ${clip.title}`} type="checkbox" checked={selectedIds.has(clip.id)} onChange={() => toggleClip(clip.id)} />
                      <div className="min-w-0 flex-1">
                        <div className="mb-2 flex flex-wrap items-center gap-2">
                          <span className={`score-badge ${clip.viralScore >= 80 ? "high" : clip.viralScore >= 60 ? "medium" : "low"}`}><Sparkles size={12} /> {clip.viralScore}</span>
                          {clip.extracted && <span className="text-[11px] text-emerald-300"><CheckCircle2 size={12} className="mr-1 inline" /> Diekstrak</span>}
                        </div>
                        <h3 className="text-sm font-semibold leading-5 text-white">{clip.title}</h3>
                        <div className="mt-2 flex items-center gap-1.5 text-xs text-indigo-200"><Clock3 size={13} /> {displayTime(clip.startTime)} <span className="text-slate-600">—</span> {displayTime(clip.endTime)}</div>
                        {clip.reason && <p className="mt-2 text-xs leading-5 text-slate-400">{clip.reason}</p>}
                        {clip.transcriptSnippet && <blockquote className="mt-2 border-l-2 border-slate-700 pl-2.5 text-xs italic leading-5 text-slate-500">{clip.transcriptSnippet}</blockquote>}
                        {clip.extracted && (
                          <div className="mt-3 flex flex-wrap gap-2">
                            <a className="secondary-button text-xs" href={`/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clip.id)}`} target="_blank" rel="noreferrer"><Play size={14} /> Putar Preview</a>
                            <a className="secondary-button text-xs" href={`/api/jobs/${encodeURIComponent(jobId)}/clips/${encodeURIComponent(clip.id)}?download=1`}><Download size={14} /> Download MP4</a>
                            <button className="primary-button text-xs" onClick={() => openClipInStudio(clip)}><LayoutTemplate size={14} /> Edit di Studio 9:16</button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
              <span className="text-xs text-slate-500">{selectedClips.length} klip dipilih</span>
              <button className="primary-button" disabled={!selectedClips.length || busy || !job?.sourceVideo} onClick={extractSelected}>
                {busy && job?.status === "extracting" ? <LoaderCircle className="animate-spin" size={16} /> : <Clapperboard size={16} />}
                Ekstrak Klip Terpilih
              </button>
            </div>
            {!job?.sourceVideo && <p className="mt-2 text-right text-xs text-amber-300">Video sumber telah dihapus; mulai ulang pekerjaan untuk mengekstrak.</p>}
          </section>
        )}
          </>
        )}
        {page === "studio" && (
          <StudioEditor
            enabled
            initialClip={studioEntry}
            refreshKey={studioRefreshKey}
            onToast={showToast}
            onStorageChange={refreshStorage}
          />
        )}

        {page === "batch" && (
          <BatchMergeStudio
            onToast={showToast}
            onOpenClip={openClipInStudio}
            onStorageChange={refreshStorage}
          />
        )}

        {page === "settings" && settingsContent}

        <footer className="mt-7 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-600">
          <span>Clipper Yuk · Klip dipotong lokal dengan FFmpeg</span>
          <span>Pastikan Anda memiliki hak untuk memproses video sumber.</span>
        </footer>
        </div>
        </div>
        </div>
      </div>
      {toast && (
        <div className={`toast ${toast.type}`} role="status">
          {toast.type === "success" ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
          {toast.message}
          <button onClick={() => setToast(null)} aria-label="Tutup notifikasi"><X size={15} /></button>
        </div>
      )}
    </main>
  );
}

export default App;
