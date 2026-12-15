import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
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
import {
  createAssDocument,
  createPortraitFilterGraph,
  createTitleText,
  createTimedSubtitleCues,
} from "./studio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const workspaceDir = path.join(rootDir, "workspace");
const downloadDir = path.join(workspaceDir, "downloads");
const clipsDir = path.join(workspaceDir, "clips");
const tempDir = path.join(workspaceDir, "temp");
const assetsDir = path.join(workspaceDir, "assets");
const renderedDir = path.join(workspaceDir, "rendered");
const app = express();
const jobs = new Map();
const renders = new Map();
const merges = new Map();
const maxUploadBytes = 5 * 1024 * 1024 * 1024;
const maxAssetBytes = 2 * 1024 * 1024 * 1024;
const allowedVideoExtensions = new Set([".mp4", ".mkv"]);

await Promise.all([downloadDir, clipsDir, tempDir, assetsDir, renderedDir].map((directory) => fs.mkdir(directory, { recursive: true })));

app.disable("x-powered-by");
app.use(express.json({ limit: "10mb" }));

function createJob(id = crypto.randomUUID()) {
  const job = {
    id,
    status: "queued",
    progress: 0,
    message: "Menyiapkan pekerjaan...",
    logs: [],
    recommendations: [],
    extracted: [],
    sourceVideo: null,
    subtitlePath: null,
    error: null,
    createdAt: new Date().toISOString(),
    extractionRunning: false,
  };
  jobs.set(id, job);
  return job;
}

function publish(job, message, progress = job.progress, status = job.status) {
  job.message = message;
  job.progress = Math.max(0, Math.min(100, Math.round(progress)));
  job.status = status;
  job.logs.push({ id: job.logs.length + 1, message, progress: job.progress, status, at: new Date().toISOString() });
}

function serializeJob(job) {
  const { extractionRunning, subtitlePath, sourceVideo, ...publicJob } = job;
  return { ...publicJob, sourceVideo: Boolean(sourceVideo) };
}

function runCommand(command, args, onOutput = () => {}) {
  return new Promise((resolve, reject) => {
    const localYtDlp = path.join(process.env.HOME || "", ".local", "bin", "yt-dlp");
    const env = command === "yt-dlp" && process.env.HOME
      ? { ...process.env, PATH: `${process.env.PATH || ""}:${path.dirname(localYtDlp)}` }
      : process.env;
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], env });
    let outputBuffer = "";
    let errorBuffer = "";
    let settled = false;
    const processOutput = (chunk, isError) => {
      const text = chunk.toString();
      if (isError) errorBuffer = `${errorBuffer}${text}`.slice(-12000);
      else outputBuffer = `${outputBuffer}${text}`.slice(-12000);
      const combined = `${outputBuffer}\n${errorBuffer}`;
      const lines = combined.split(/\r?\n/);
      for (const line of lines.slice(-4)) if (line.trim()) onOutput(line.trim());
    };
    child.stdout.on("data", (chunk) => processOutput(chunk, false));
    child.stderr.on("data", (chunk) => processOutput(chunk, true));
    child.once("error", (error) => {
      settled = true;
      reject(new Error(`${command} tidak tersedia atau gagal dijalankan: ${error.message}`));
    });
    child.once("close", (code) => {
      if (settled) return;
      if (code === 0) resolve(`${outputBuffer}\n${errorBuffer}`);
      else reject(new Error(`${command} berhenti dengan kode ${code}: ${errorBuffer.trim().slice(-1500) || outputBuffer.trim().slice(-1500)}`));
    });
  });
}

function requiredText(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} wajib diisi.`);
  return value.trim();
}

function validateProviderConfig(config) {
  if (!config || typeof config !== "object") throw new Error("Pengaturan API belum dikirim.");
  const baseUrl = requiredText(config.baseUrl, "Base URL");
  const apiKey = requiredText(config.apiKey, "API Key");
  const modelId = requiredText(config.modelId, "Model ID");
  if (apiKey.length > 4096 || modelId.length > 300) throw new Error("API Key atau Model ID terlalu panjang.");
  return { baseUrl, apiKey, modelId };
}

async function providerFetch(url, options) {
  await validatePublicHttpUrl(url);
  let response;
  try {
    response = await fetch(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    if (error.name === "TimeoutError") throw new Error("Permintaan ke penyedia AI melewati batas waktu 3 menit.");
    throw new Error(`Tidak dapat terhubung ke penyedia AI: ${error.message}`);
  }
  return response;
}

function providerError(response, body) {
  const detail = typeof body?.error === "string"
    ? body.error
    : body?.error?.message || body?.message || `HTTP ${response.status}`;
  return new Error(`Penyedia AI menolak permintaan (${response.status}): ${String(detail).slice(0, 500)}`);
}

async function checkProvider(config) {
  const endpoint = completionEndpoint(config.baseUrl);
  const response = await providerFetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.modelId,
      messages: [{ role: "user", content: "Reply with OK." }],
      max_tokens: 5,
    }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw providerError(response, body);
  return { ok: true, message: `Koneksi berhasil. Model: ${body.model || config.modelId}` };
}

async function readJsonBody(response) {
  const body = await response.json().catch(() => null);
  if (!response.ok) throw providerError(response, body);
  return body;
}

async function transcribeAudioSegment(config, videoPath, chunk, job) {
  const audioPath = path.join(tempDir, `${job.id}-${chunk.index}.mp3`);
  try {
    await runCommand("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", String(chunk.start), "-t", String(chunk.end - chunk.start),
      "-i", videoPath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k",
      "-f", "mp3", audioPath,
    ]);
    const audio = await fs.readFile(audioPath);
    const form = new FormData();
    form.append("model", config.modelId);
    form.append("response_format", "verbose_json");
    form.append("file", new Blob([audio], { type: "audio/mpeg" }), `segment-${chunk.index + 1}.mp3`);
    const response = await providerFetch(transcriptionEndpoint(config.baseUrl), {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}` },
      body: form,
    });
    const result = await readJsonBody(response);
    if (Array.isArray(result.segments)) {
      return result.segments.flatMap((segment) => {
        const start = Number(segment.start);
        const end = Number(segment.end);
        const text = String(segment.text ?? "").trim();
        if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
        return [{ start: chunk.start + start, end: chunk.start + end, text }];
      });
    }
    if (typeof result.text !== "string" || !result.text.trim()) return [];
    return [{ start: chunk.start, end: chunk.end, text: result.text.trim() }];
  } finally {
    await fs.rm(audioPath, { force: true });
  }
}

function extractJson(content) {
  const text = String(content ?? "").trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error("Respons AI bukan JSON yang valid.");
  }
}

async function analyzeChunk(config, chunk, index, total, targetCount, durationRange, job, sourceCues) {
  publish(job, `Menganalisis Segmen ${index + 1} dari ${total}...`, 45 + ((index + 1) / total) * 45, "analyzing");
  const startTime = secondsToTimestamp(chunk.start);
  const endTime = secondsToTimestamp(chunk.end);
  const prompt = [
    "Anda adalah editor video pendek. Gunakan hanya materi dalam transkrip bertimestamp berikut; jangan mengarang kutipan.",
    `Pilih maksimal ${targetCount} momen paling menarik dalam rentang segmen ini.`,
    `Semua startTime dan endTime harus berupa waktu absolut HH:MM:SS di video, berada di antara ${startTime} dan ${endTime}.`,
    `Durasi setiap klip harus ${durationRange.min}-${durationRange.max} detik.`,
    "Kembalikan hanya objek JSON dengan properti clips, berupa array objek dengan properti id, title, startTime, endTime, viralScore (bilangan bulat 1-100), reason, transcriptSnippet.",
    "Jika tidak ada momen yang layak, kembalikan {\"clips\":[]}.",
    `TRANSKRIP:\n${chunk.text}`,
  ].join("\n\n");
  const response = await providerFetch(completionEndpoint(config.baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: config.modelId,
      messages: [
        { role: "system", content: "Kembalikan JSON valid saja sesuai skema yang diminta." },
        { role: "user", content: prompt },
      ],
      response_format: { type: "json_object" },
      max_tokens: 5000,
    }),
  });
  const result = await readJsonBody(response);
  const clips = extractJson(result.choices?.[0]?.message?.content).clips;
  if (!Array.isArray(clips)) throw new Error(`Respons Segmen ${index + 1} tidak memiliki array clips.`);
  const validated = [];
  for (const clip of clips.slice(0, targetCount)) {
    const start = timestampToSeconds(clip.startTime);
    const end = timestampToSeconds(clip.endTime);
    const score = Number(clip.viralScore);
    if (start === null || end === null || start < chunk.start || end > chunk.end || end <= start) continue;
    if (end - start < durationRange.min || end - start > durationRange.max) continue;
    if (!Number.isFinite(score) || score < 1 || score > 100) continue;
    const id = `${job.id.slice(0, 8)}-${crypto.randomUUID().slice(0, 8)}`;
    const transcriptSnippet = String(clip.transcriptSnippet ?? "").trim().slice(0, 1200);
    const subtitleCues = createTimedSubtitleCues(sourceCues, start, end, transcriptSnippet, id);
    validated.push({
      id,
      title: String(clip.title ?? "").trim().slice(0, 200) || "Klip pilihan",
      startTime: secondsToTimestamp(start),
      endTime: secondsToTimestamp(end),
      viralScore: Math.round(score),
      reason: String(clip.reason ?? "").trim().slice(0, 600),
      transcriptSnippet,
      subtitleCues,
      extracted: false,
    });
  }
  return validated;
}

async function locateVideo(directory) {
  const files = await fs.readdir(directory);
  const video = files.find((file) => allowedVideoExtensions.has(path.extname(file).toLowerCase()));
  return video ? path.join(directory, video) : null;
}

async function processJob(job, input) {
  try {
    const config = validateProviderConfig(input.config);
    const targetCount = Number(input.targetCount ?? 4);
    if (!Number.isInteger(targetCount) || targetCount < 1 || targetCount > 10) {
      throw new Error("Target klip per 30 menit harus berupa angka 1-10.");
    }
    const durationRange = parseDurationRange(input.durationRange ?? "30-60");
    const jobDirectory = path.join(downloadDir, job.id);
    await fs.mkdir(jobDirectory, { recursive: true });
    let subtitlePath = null;
    if (input.sourceType === "youtube") {
      const videoUrl = requiredText(input.url, "Link YouTube");
      let parsedUrl;
      try {
        parsedUrl = new URL(videoUrl);
      } catch {
        throw new Error("Link YouTube tidak valid.");
      }
      if (!["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be", "www.youtube-nocookie.com"].includes(parsedUrl.hostname.toLowerCase())) {
        throw new Error("Masukkan URL YouTube yang valid.");
      }
      publish(job, "Mengunduh video YouTube (maksimal 720p)...", 5, "downloading");
      await runCommand("yt-dlp", [
        "--no-playlist",
        "-f", "bv*[height<=720][ext=mp4]+ba[ext=m4a]/b[height<=720][ext=mp4]/b[height<=720]",
        "--merge-output-format", "mp4",
        "--write-subs", "--write-auto-subs",
        "--sub-langs", "id,en.*,en",
        "--sub-format", "vtt/best",
        "--output", path.join(jobDirectory, "%(id)s.%(ext)s"),
        videoUrl,
      ], (line) => {
        const percent = line.match(/(\d+(?:\.\d+)?)%/);
        if (percent) publish(job, `Mengunduh video... ${Math.floor(Number(percent[1]))}%`, Math.min(24, 5 + Number(percent[1]) * 0.19), "downloading");
      });
      subtitlePath = (await fs.readdir(jobDirectory))
        .filter((file) => /\.(?:srt|vtt)$/i.test(file))
        .map((file) => path.join(jobDirectory, file))[0] ?? null;
      job.sourceVideo = await locateVideo(jobDirectory);
    } else if (input.sourceType === "upload") {
      const videoFile = input.files?.video?.[0];
      if (!videoFile) throw new Error("Pilih file video MP4 atau MKV.");
      if (!allowedVideoExtensions.has(path.extname(videoFile.originalname).toLowerCase())) {
        throw new Error("Format video yang didukung hanya MP4 dan MKV.");
      }
      const target = path.join(jobDirectory, `${crypto.randomUUID()}${path.extname(videoFile.originalname).toLowerCase()}`);
      await fs.rename(videoFile.path, target);
      job.sourceVideo = target;
      const subtitleFile = input.files?.subtitle?.[0];
      if (subtitleFile) {
        if (!/\.srt$/i.test(subtitleFile.originalname)) throw new Error("File subtitle harus berformat SRT.");
        subtitlePath = path.join(jobDirectory, `${crypto.randomUUID()}.srt`);
        await fs.rename(subtitleFile.path, subtitlePath);
      }
    } else {
      throw new Error("Pilih sumber video YouTube atau unggahan file.");
    }

    if (!job.sourceVideo) throw new Error("Video tidak berhasil diunduh atau tidak ditemukan.");
    publish(job, "Membaca durasi video...", 25, "analyzing");
    const probeOutput = await runCommand("ffprobe", [
      "-v", "error", "-show_entries", "format=duration",
      "-of", "default=noprint_wrappers=1:nokey=1", job.sourceVideo,
    ]);
    const duration = Number(probeOutput.trim().split(/\s+/).at(-1));
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("Durasi video tidak dapat dibaca.");
    let cues = [];
    if (subtitlePath) cues = parseSubtitle(await fs.readFile(subtitlePath, "utf8"));
    if (cues.length === 0) {
      publish(job, "Subtitle tidak ditemukan; mencoba transkripsi audio melalui API...", 26, "transcribing");
      const chunks = splitTranscriptIntoChunks([], duration);
      for (const chunk of chunks) {
        publish(job, `Mentranskripsikan audio segmen ${chunk.index + 1} dari ${chunks.length}...`, 26 + ((chunk.index + 1) / chunks.length) * 22, "transcribing");
        cues.push(...await transcribeAudioSegment(config, job.sourceVideo, chunk, job));
      }
      if (cues.length === 0) throw new Error("Transkripsi tidak menghasilkan teks. Tambahkan file subtitle SRT atau pilih model yang mendukung audio/transkripsi.");
    }
    const chunks = splitTranscriptIntoChunks(cues, duration);
    const recommendations = [];
    for (let index = 0; index < chunks.length; index += 1) {
      recommendations.push(...await analyzeChunk(config, chunks[index], index, chunks.length, targetCount, durationRange, job, cues));
      job.recommendations = [...recommendations];
    }
    job.subtitlePath = subtitlePath;
    publish(job, `Analisis selesai. ${recommendations.length} rekomendasi klip ditemukan.`, 100, "completed");
  } catch (error) {
    job.error = error.message || "Terjadi kesalahan saat memproses video.";
    publish(job, job.error, job.progress, "failed");
  } finally {
    if (job.id) {
      const entries = await fs.readdir(tempDir).catch(() => []);
      await Promise.all(entries.filter((name) => name.startsWith(job.id)).map((name) => fs.rm(path.join(tempDir, name), { force: true })));
    }
  }
}

function uploadMiddleware(req, res, next) {
  req.jobId = crypto.randomUUID();
  const destination = path.join(downloadDir, req.jobId);
  fs.mkdir(destination, { recursive: true })
    .then(() => {
      const storage = multer.diskStorage({
        destination: (_request, _file, callback) => callback(null, destination),
        filename: (_request, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
      });
      multer({
        storage,
        limits: { fileSize: maxUploadBytes, files: 2 },
      }).fields([{ name: "video", maxCount: 1 }, { name: "subtitle", maxCount: 1 }])(req, res, next);
    })
    .catch(next);
}

app.post("/api/test-connection", async (req, res, next) => {
  try {
    const config = validateProviderConfig(req.body);
    res.json(await checkProvider(config));
  } catch (error) {
    next(error);
  }
});

app.post("/api/jobs", (req, res) => {
  const job = createJob();
  void processJob(job, req.body);
  res.status(202).json({ jobId: job.id });
});

app.post("/api/jobs/upload", uploadMiddleware, (req, res) => {
  const job = createJob(req.jobId);
  const input = {
    sourceType: "upload",
    config: req.body.config ? JSON.parse(req.body.config) : null,
    targetCount: req.body.targetCount,
    durationRange: req.body.durationRange,
    files: req.files,
  };
  void processJob(job, input);
  res.status(202).json({ jobId: job.id });
  next();
});

app.get("/api/jobs/:jobId", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Pekerjaan tidak ditemukan." });
  return res.json(serializeJob(job));
});

app.get("/api/jobs/:jobId/events", (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).end();
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let lastId = Number(req.get("Last-Event-ID") || req.query.after || 0);
  let lastSnapshotId = -1;
  let lastWriteAt = Date.now();
  const sendNewEvents = () => {
    let sent = false;
    for (const event of job.logs) {
      if (event.id <= lastId) continue;
      res.write(`id: ${event.id}\nevent: progress\ndata: ${JSON.stringify(event)}\n\n`);
      lastId = event.id;
      sent = true;
    }
    if (job.logs.length !== lastSnapshotId) {
      res.write(`event: snapshot\ndata: ${JSON.stringify(serializeJob(job))}\n\n`);
      lastSnapshotId = job.logs.length;
      sent = true;
    }
    if (sent) lastWriteAt = Date.now();
    return sent;
  };
  sendNewEvents();
  const timer = setInterval(() => {
    if (!sendNewEvents() && Date.now() - lastWriteAt > 15_000) {
      res.write(": keepalive\n\n");
      lastWriteAt = Date.now();
    }
  }, 500);
  req.on("close", () => clearInterval(timer));
});

app.post("/api/jobs/:jobId/extract", async (req, res) => {
  const job = jobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: "Pekerjaan tidak ditemukan." });
  if (!job.sourceVideo) return res.status(409).json({ error: "Video sumber sudah dihapus. Mulai pekerjaan baru untuk mengekstrak klip." });
  if (!Array.isArray(req.body.clipIds) || req.body.clipIds.length === 0) {
    return res.status(400).json({ error: "Pilih minimal satu klip untuk diekstrak." });
  }
  if (job.extractionRunning) return res.status(409).json({ error: "Ekstraksi klip sedang berlangsung." });
  const selected = req.body.clipIds.map((id) => job.recommendations.find((clip) => clip.id === id)).filter(Boolean);
  if (selected.length !== req.body.clipIds.length) return res.status(400).json({ error: "Pilihan klip tidak valid." });
  job.extractionRunning = true;
  res.status(202).json({ accepted: true, count: selected.length });
  try {
    const jobClipDir = path.join(clipsDir, job.id);
    await fs.mkdir(jobClipDir, { recursive: true });
    for (let index = 0; index < selected.length; index += 1) {
      const clip = selected[index];
      publish(job, `Mengekstrak klip ${index + 1} dari ${selected.length}: ${clip.title}`, 100, "extracting");
      const fileName = `${String(clip.title).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "clip"}-${clip.id.slice(-8)}.mp4`;
      const outputPath = path.join(jobClipDir, fileName);
      await runCommand("ffmpeg", [
        "-hide_banner", "-loglevel", "error", "-y",
        "-ss", clip.startTime, "-to", clip.endTime, "-i", job.sourceVideo,
        "-c", "copy", "-avoid_negative_ts", "make_zero", outputPath,
      ]);
      const stat = await fs.stat(outputPath);
      if (stat.size === 0) throw new Error(`Klip ${clip.title} kosong setelah diekstrak.`);
      clip.extracted = true;
      clip.fileName = fileName;
      clip.durationSeconds = timestampToSeconds(clip.endTime) - timestampToSeconds(clip.startTime);
      job.extracted.push({ id: clip.id, title: clip.title, fileName, size: stat.size });
    }
    publish(job, `${selected.length} klip berhasil diekstrak.`, 100, "completed");
  } catch (error) {
    job.error = error.message;
    publish(job, `Ekstraksi gagal: ${error.message}`, 100, "failed");
  } finally {
    job.extractionRunning = false;
  }
  return undefined;
});

app.get("/api/jobs/:jobId/clips/:clipId", async (req, res, next) => {
  try {
    const job = jobs.get(req.params.jobId);
    const clip = job?.recommendations.find((item) => item.id === req.params.clipId && item.extracted && item.fileName);
    if (!clip) return res.status(404).json({ error: "File klip tidak ditemukan." });
    const filePath = path.join(clipsDir, job.id, clip.fileName);
    await fs.access(filePath);
    if (req.query.download === "1") res.download(filePath, clip.fileName);
    else res.type("video/mp4").sendFile(filePath);
    return undefined;
  } catch (error) {
    return next(error);
  }
});

async function getVideoDuration(filePath) {
  const output = await runCommand("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]);
  const duration = Number(output.trim().split(/\s+/).at(-1));
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Durasi file video tidak dapat dibaca.");
  return duration;
}

async function hasAudioStream(filePath) {
  const output = await runCommand("ffprobe", [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type",
    "-of", "csv=p=0", filePath,
  ]);
  return output.trim().includes("audio");
}

function findStudioClipPath(clipKey) {
  const parts = typeof clipKey === "string" ? clipKey.split("/") : [];
  if (parts.length !== 2
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parts[0])
    || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.mp4$/i.test(parts[1])) {
    const error = new Error("Klip Studio tidak valid.");
    error.status = 400;
    throw error;
  }
  const clipPath = path.resolve(clipsDir, parts[0], parts[1]);
  if (!clipPath.startsWith(`${path.resolve(clipsDir)}${path.sep}`)) {
    const error = new Error("Jalur klip tidak valid.");
    error.status = 400;
    throw error;
  }
  return { jobId: parts[0], fileName: parts[1], filePath: clipPath };
}

function publishRender(render, message, progress = render.progress, status = render.status) {
  render.message = message;
  render.progress = Math.max(0, Math.min(100, Math.round(progress)));
  render.status = status;
  render.updatedAt = new Date().toISOString();
}

function publicRender(render) {
  return {
    id: render.id,
    status: render.status,
    progress: render.progress,
    message: render.message,
    error: render.error,
    fileUrl: render.status === "completed" ? `/api/renders/${render.id}/file` : null,
    downloadUrl: render.status === "completed" ? `/api/renders/${render.id}/file?download=1` : null,
    updatedAt: render.updatedAt,
  };
}

function runRenderCommand(args, duration, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdoutBuffer = "";
    let stderrBuffer = "";
    let settled = false;
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || "";
      for (const line of lines) {
        const time = line.match(/^out_time_ms=(\d+)/);
        if (time) onProgress(Math.min(98, (Number(time[1]) / 1_000_000 / duration) * 100));
        if (line === "progress=end") onProgress(99);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderrBuffer = `${stderrBuffer}${chunk.toString()}`.slice(-8000);
    });
    child.once("error", (error) => {
      settled = true;
      reject(new Error(`ffmpeg tidak tersedia atau gagal dijalankan: ${error.message}`));
    });
    child.once("close", (code) => {
      if (settled) return;
      if (code === 0) resolve();
      else reject(new Error(`Render FFmpeg gagal dengan kode ${code}: ${stderrBuffer.trim().slice(-1600) || "Tidak ada detail error."}`));
    });
  });
}

async function renderVideoFile(options, outputPath, renderTempDir, onProgress = () => {}) {
  const titlePath = path.join(renderTempDir, "title.txt");
  const subtitlePath = path.join(renderTempDir, "subtitles.ass");
  await fs.mkdir(renderTempDir, { recursive: true });
  const filterOptions = {
    layout: options.layout,
    pan: options.pan,
    zoom: options.zoom,
    titlePreset: options.title.preset,
    titlePosition: options.title.position,
    titleFontSize: options.title.fontSize,
  };
  if (options.title.enabled && options.title.text.trim()) {
    await fs.writeFile(titlePath, createTitleText(options.title.text.trim(), options.title.fontSize), "utf8");
    filterOptions.titleFile = titlePath;
  }
  if (options.subtitles.length > 0) {
    const ass = createAssDocument({
      subtitles: options.subtitles,
      trimStart: options.trimStart,
      trimEnd: options.trimEnd,
      style: options.subtitleStyle,
      fontSize: options.subtitleFontSize,
      position: options.subtitlePosition,
    });
    await fs.writeFile(subtitlePath, ass, "utf8");
    filterOptions.subtitleFile = subtitlePath;
  }
  const graph = createPortraitFilterGraph(filterOptions);
  const filters = [graph.filterComplex];
  let audioMap = null;
  const duration = options.trimEnd - options.trimStart;
  if (options.layout === "split" && !options.muteCompanionAudio && options.hasCompanionAudio) {
    if (options.hasMainAudio) {
      filters.push("[0:a]aresample=async=1:first_pts=0[mainaudio]");
      filters.push("[1:a]aresample=async=1:first_pts=0[compaudio]");
      filters.push("[mainaudio][compaudio]amix=inputs=2:duration=first:dropout_transition=2[aout]");
    } else {
      filters.push("[1:a]aresample=async=1:first_pts=0[aout]");
    }
    audioMap = "[aout]";
  } else if (options.hasMainAudio) {
    audioMap = "0:a:0";
  }
  const args = [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", String(options.trimStart),
    "-t", String(duration),
    "-i", options.clipPath,
  ];
  if (options.layout === "split") args.push("-stream_loop", "-1", "-i", options.companionPath);
  if (!audioMap) {
    const silenceInputIndex = options.layout === "split" ? 2 : 1;
    args.push("-f", "lavfi", "-t", String(duration), "-i", "anullsrc=channel_layout=stereo:sample_rate=44100");
    audioMap = `${silenceInputIndex}:a:0`;
  }
  args.push(
    "-t", String(duration),
    "-filter_complex", filters.filter(Boolean).join(";"),
    "-map", graph.videoLabel,
    "-map", audioMap,
    "-r", "30",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
    "-movflags", "+faststart", "-progress", "pipe:1", "-nostats",
    outputPath,
  );
  await runRenderCommand(args, duration, onProgress);
  const stat = await fs.stat(outputPath);
  if (stat.size === 0) throw new Error("FFmpeg menghasilkan file render kosong.");
  return stat;
}

async function performRender(render, options) {
  const renderTempDir = path.join(tempDir, render.id);
  const outputPath = path.join(renderedDir, `${render.id}.mp4`);
  try {
    publishRender(render, "Merender klip vertikal 1080 × 1920...", 1, "rendering");
    let lastProgress = 1;
    const stat = await renderVideoFile(options, outputPath, renderTempDir, (progress) => {
      const rounded = Math.floor(progress);
      if (rounded <= lastProgress) return;
      lastProgress = rounded;
      publishRender(render, `Merender klip... ${rounded}%`, rounded, "rendering");
    });
    render.fileName = `${render.id}.mp4`;
    render.fileSize = stat.size;
    publishRender(render, "Render selesai dan siap diunduh.", 100, "completed");
  } catch (error) {
    render.error = error.message || "Render gagal.";
    publishRender(render, render.error, render.progress, "failed");
    await fs.rm(outputPath, { force: true });
  } finally {
    await fs.rm(renderTempDir, { recursive: true, force: true });
  }
}

app.get("/api/studio/clips", async (_req, res, next) => {
  try {
    const clips = [];
    for (const jobEntry of await fs.readdir(clipsDir, { withFileTypes: true })) {
      if (!jobEntry.isDirectory() || !/^[0-9a-f-]{36}$/i.test(jobEntry.name)) continue;
      const directory = path.join(clipsDir, jobEntry.name);
      const files = await fs.readdir(directory, { withFileTypes: true });
      for (const file of files) {
        if (!file.isFile() || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.mp4$/i.test(file.name)) continue;
        const job = jobs.get(jobEntry.name);
        const clip = job?.recommendations.find((item) => item.fileName === file.name);
        const filePath = path.join(directory, file.name);
        const [stat, durationSeconds] = await Promise.all([
          fs.stat(filePath),
          clip?.durationSeconds ? Promise.resolve(clip.durationSeconds) : getVideoDuration(filePath),
        ]);
        clips.push({
          key: `${jobEntry.name}/${file.name}`,
          jobId: jobEntry.name,
          fileName: file.name,
          title: clip?.title || path.basename(file.name, path.extname(file.name)).replace(/-/g, " "),
          titleText: clip?.title || path.basename(file.name, path.extname(file.name)).replace(/-/g, " "),
          transcriptSnippet: clip?.transcriptSnippet || "",
          subtitleCues: clip?.subtitleCues || [],
          viralScore: clip?.viralScore ?? 0,
          reason: clip?.reason || "",
          startTime: clip?.startTime || "00:00:00",
          endTime: clip?.endTime || null,
          durationSeconds,
          size: stat.size,
        });
      }
    }
    clips.sort((left, right) => left.title.localeCompare(right.title));
    res.json({ clips });
  } catch (error) {
    next(error);
  }
});

app.get("/api/studio/clips/:jobId/:fileName", async (req, res, next) => {
  try {
    const { filePath } = findStudioClipPath(`${req.params.jobId}/${req.params.fileName}`);
    await fs.access(filePath);
    return res.type("video/mp4").sendFile(filePath);
  } catch (error) {
    return next(error);
  }
});

const assetStorage = multer.diskStorage({
  destination: (_req, _file, callback) => callback(null, assetsDir),
  filename: (_req, file, callback) => callback(null, `${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
});
const assetUpload = multer({
  storage: assetStorage,
  limits: { fileSize: maxAssetBytes, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!allowedVideoExtensions.has(path.extname(file.originalname).toLowerCase())) {
      const error = new Error("Video pendamping hanya boleh berformat MP4 atau MKV.");
      error.status = 400;
      callback(error);
      return;
    }
    callback(null, true);
  },
}).single("video");

app.get("/api/studio/assets", async (_req, res, next) => {
  try {
    const assets = [];
    for (const file of await fs.readdir(assetsDir, { withFileTypes: true })) {
      if (!file.isFile() || !/^[0-9a-f-]{36}\.(mp4|mkv)$/i.test(file.name)) continue;
      const filePath = path.join(assetsDir, file.name);
      const stat = await fs.stat(filePath);
      let name = file.name;
      try {
        const metadata = JSON.parse(await fs.readFile(`${filePath}.json`, "utf8"));
        if (typeof metadata.originalName === "string" && metadata.originalName.trim()) name = metadata.originalName;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      assets.push({ id: file.name, name, size: stat.size });
    }
    res.json({ assets });
  } catch (error) {
    next(error);
  }
});

app.get("/api/studio/assets/:assetId", async (req, res, next) => {
  try {
    if (!/^[0-9a-f-]{36}\.(mp4|mkv)$/i.test(req.params.assetId)) {
      return res.status(400).json({ error: "Video pendamping tidak valid." });
    }
    const assetPath = path.resolve(assetsDir, req.params.assetId);
    if (!assetPath.startsWith(`${path.resolve(assetsDir)}${path.sep}`)) {
      return res.status(400).json({ error: "Jalur video pendamping tidak valid." });
    }
    await fs.access(assetPath);
    return res.type(path.extname(assetPath).toLowerCase() === ".mkv" ? "video/x-matroska" : "video/mp4").sendFile(assetPath);
  } catch (error) {
    return next(error);
  }
});

app.post("/api/studio/assets", (req, res, next) => {
  assetUpload(req, res, async (error) => {
    if (error) return next(error);
    if (!req.file) return res.status(400).json({ error: "Pilih file video pendamping." });
    try {
      await fs.writeFile(`${req.file.path}.json`, JSON.stringify({ originalName: req.file.originalname }), "utf8");
      return res.status(201).json({
        asset: { id: req.file.filename, name: req.file.originalname, size: req.file.size },
      });
    } catch (writeError) {
      await fs.rm(req.file.path, { force: true });
      return next(writeError);
    }
  });
});

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

async function createRenderOptions(body) {
  const { fileName, filePath } = findStudioClipPath(body.clipKey);
  await fs.access(filePath);
  const duration = await getVideoDuration(filePath);
  const trimStart = Number(body.trimStart);
  const trimEnd = Number(body.trimEnd);
  if (!Number.isFinite(trimStart) || !Number.isFinite(trimEnd) || trimStart < 0 || trimEnd <= trimStart || trimEnd > duration + 0.05) {
    throw badRequest("Trim Start dan Trim End harus berada di dalam durasi klip.");
  }
  const layout = body.layout;
  if (!["portrait", "blurred", "split"].includes(layout)) throw badRequest("Pilih layout portrait, blurred, atau split.");
  const pan = Number(body.pan ?? 0);
  const zoom = Number(body.zoom ?? 1);
  if (!Number.isFinite(pan) || pan < -100 || pan > 100 || !Number.isFinite(zoom) || zoom < 1 || zoom > 2) {
    throw badRequest("Pan harus antara -100 dan 100, Zoom antara 100% dan 200%.");
  }
  const titleInput = body.title && typeof body.title === "object" ? body.title : {};
  const title = {
    enabled: titleInput.enabled === true,
    text: typeof titleInput.text === "string" ? titleInput.text.trim() : "",
    preset: titleInput.preset || "viral",
    position: titleInput.position || "top",
    fontSize: Number(titleInput.fontSize ?? 64),
  };
  if (title.text.length > 500 || !["viral", "redBox", "cleanWhite", "whiteBox"].includes(title.preset)
    || !["top", "centerTop"].includes(title.position) || !Number.isInteger(title.fontSize) || title.fontSize < 28 || title.fontSize > 120) {
    throw badRequest("Pengaturan judul tidak valid.");
  }
  const subtitles = body.subtitles ?? [];
  if (!Array.isArray(subtitles) || subtitles.length > 1000) throw badRequest("Daftar subtitle harus berisi maksimal 1000 baris.");
  let subtitleCharacters = 0;
  for (const cue of subtitles) {
    if (!cue || typeof cue !== "object"
      || !Number.isFinite(Number(cue.start)) || !Number.isFinite(Number(cue.end))
      || Number(cue.start) < 0 || Number(cue.end) <= Number(cue.start) || Number(cue.end) > duration + 0.05
      || typeof cue.text !== "string" || cue.text.length > 2000) {
      throw badRequest("Salah satu baris subtitle memiliki waktu atau teks yang tidak valid.");
    }
    subtitleCharacters += cue.text.length;
  }
  if (subtitleCharacters > 250_000) throw badRequest("Total teks subtitle terlalu besar.");
  const subtitleStyle = body.subtitleStyle || "classicYellow";
  const subtitlePosition = body.subtitlePosition || "safeBottom";
  const subtitleFontSize = Number(body.subtitleFontSize ?? 54);
  if (!["classicYellow", "whiteOutline", "darkBox"].includes(subtitleStyle)
    || !["safeBottom", "middleBottom"].includes(subtitlePosition)
    || !Number.isInteger(subtitleFontSize) || subtitleFontSize < 18 || subtitleFontSize > 96) {
    throw badRequest("Pengaturan gaya subtitle tidak valid.");
  }
  let companionPath = null;
  let hasCompanionAudio = false;
  const hasMainAudio = await hasAudioStream(filePath);
  if (layout === "split") {
    const assetId = body.companionAssetId;
    if (typeof assetId !== "string" || !/^[0-9a-f-]{36}\.(mp4|mkv)$/i.test(assetId)) {
      throw badRequest("Pilih video pendamping untuk layout Split Screen.");
    }
    companionPath = path.resolve(assetsDir, assetId);
    if (!companionPath.startsWith(`${path.resolve(assetsDir)}${path.sep}`)) throw badRequest("Jalur video pendamping tidak valid.");
    await fs.access(companionPath);
    hasCompanionAudio = await hasAudioStream(companionPath);
  }
  return {
    clipPath: filePath,
    fileName,
    sourceTitle: path.basename(fileName, path.extname(fileName)).replace(/-/g, " "),
    trimStart,
    trimEnd: Math.min(trimEnd, duration),
    layout,
    pan,
    zoom,
    title,
    subtitles,
    subtitleStyle,
    subtitlePosition,
    subtitleFontSize,
    hasMainAudio,
    hasCompanionAudio,
    companionPath,
    muteCompanionAudio: body.muteCompanionAudio !== false,
  };
}

app.post("/api/render-clip", async (req, res, next) => {
  try {
    const options = await createRenderOptions(req.body || {});
    const renderId = crypto.randomUUID();
    const render = {
      id: renderId,
      title: options.title.text || options.sourceTitle,
      status: "queued",
      progress: 0,
      message: "Menyiapkan render...",
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    renders.set(renderId, render);
    void performRender(render, options);
    return res.status(202).json({ render: publicRender(render) });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/renders/:renderId", (req, res) => {
  const render = renders.get(req.params.renderId);
  if (!render) return res.status(404).json({ error: "Render tidak ditemukan." });
  return res.json(publicRender(render));
});

app.get("/api/renders/:renderId/file", async (req, res, next) => {
  try {
    const render = renders.get(req.params.renderId);
    if (!render || render.status !== "completed") return res.status(404).json({ error: "File render belum tersedia." });
    const filePath = path.join(renderedDir, render.fileName);
    await fs.access(filePath);
    if (req.query.download === "1") return res.download(filePath, `clipper-yuk-${render.id}.mp4`);
    return res.type("video/mp4").sendFile(filePath);
  } catch (error) {
    return next(error);
  }
});

function publishMerge(merge, message, progress = merge.progress, status = merge.status) {
  merge.message = message;
  merge.progress = Math.max(0, Math.min(100, Math.round(progress)));
  merge.status = status;
  merge.updatedAt = new Date().toISOString();
}

function publicMerge(merge) {
  return {
    id: merge.id,
    status: merge.status,
    progress: merge.progress,
    message: merge.message,
    error: merge.error,
    fileName: merge.status === "completed" ? merge.fileName : null,
    fileUrl: merge.status === "completed" ? `/api/rendered/${encodeURIComponent(merge.fileName)}` : null,
    downloadUrl: merge.status === "completed" ? `/api/rendered/${encodeURIComponent(merge.fileName)}?download=1` : null,
    updatedAt: merge.updatedAt,
  };
}

function createCrossfadeFilter(durations) {
  const filters = [];
  for (let index = 0; index < durations.length; index += 1) {
    filters.push(`[${index}:v]fps=30,settb=AVTB,setpts=PTS-STARTPTS,format=yuv420p[v${index}]`);
    filters.push(`[${index}:a]aformat=sample_rates=44100:channel_layouts=stereo,asetpts=PTS-STARTPTS[a${index}]`);
  }
  let videoLabel = "v0";
  let audioLabel = "a0";
  let accumulatedDuration = durations[0];
  for (let index = 1; index < durations.length; index += 1) {
    const nextVideo = `vx${index}`;
    const nextAudio = `ax${index}`;
    const offset = Math.max(0, accumulatedDuration - 0.5);
    filters.push(`[${videoLabel}][v${index}]xfade=transition=fade:duration=0.5:offset=${offset.toFixed(6)}[${nextVideo}]`);
    filters.push(`[${audioLabel}][a${index}]acrossfade=d=0.5:c1=tri:c2=tri[${nextAudio}]`);
    videoLabel = nextVideo;
    audioLabel = nextAudio;
    accumulatedDuration += durations[index] - 0.5;
  }
  return { filterComplex: filters.join(";"), videoLabel: `[${videoLabel}]`, audioLabel: `[${audioLabel}]` };
}

async function performMerge(merge, options) {
  const mergeTempDir = path.join(tempDir, merge.id);
  const outputPath = path.join(renderedDir, merge.fileName);
  try {
    await fs.mkdir(mergeTempDir, { recursive: true });
    const segmentPaths = [];
    for (let index = 0; index < options.clips.length; index += 1) {
      const segmentPath = path.join(mergeTempDir, `segment-${String(index + 1).padStart(3, "0")}.mp4`);
      const segmentTemp = path.join(mergeTempDir, `segment-${String(index + 1).padStart(3, "0")}`);
      const progressStart = (index / options.clips.length) * 70;
      const progressSpan = 70 / options.clips.length;
      publishMerge(merge, `Merender klip ${index + 1} dari ${options.clips.length}...`, progressStart, "rendering");
      await renderVideoFile(options.clips[index], segmentPath, segmentTemp, (progress) => {
        publishMerge(
          merge,
          `Merender klip ${index + 1} dari ${options.clips.length}... ${Math.floor(progress)}%`,
          progressStart + (progress / 100) * progressSpan,
          "rendering",
        );
      });
      segmentPaths.push(segmentPath);
    }

    if (options.transition === "hardCut") {
      publishMerge(merge, "Menggabungkan segmen tanpa jeda...", 75, "merging");
      const concatPath = path.join(mergeTempDir, "concat_list.txt");
      const concatContent = segmentPaths.map((filePath) => `file '${filePath}'`).join("\n");
      await fs.writeFile(concatPath, `${concatContent}\n`, "utf8");
      const totalDuration = options.durations.reduce((sum, duration) => sum + duration, 0);
      await runRenderCommand([
        "-hide_banner", "-loglevel", "error", "-y",
        "-f", "concat", "-safe", "0", "-i", concatPath,
        "-c", "copy", "-movflags", "+faststart", "-progress", "pipe:1", "-nostats",
        outputPath,
      ], totalDuration, (progress) => {
        publishMerge(merge, `Menggabungkan segmen... ${Math.floor(progress)}%`, 75 + (progress / 100) * 24, "merging");
      });
    } else {
      publishMerge(merge, "Menerapkan transisi crossfade 0,5 detik...", 75, "merging");
      const graph = createCrossfadeFilter(options.durations);
      const args = ["-hide_banner", "-loglevel", "error", "-y"];
      for (const segmentPath of segmentPaths) args.push("-i", segmentPath);
      args.push(
        "-filter_complex", graph.filterComplex,
        "-map", graph.videoLabel, "-map", graph.audioLabel,
        "-r", "30",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
        "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-ac", "2",
        "-movflags", "+faststart", "-progress", "pipe:1", "-nostats",
        outputPath,
      );
      const outputDuration = options.durations.reduce((sum, duration) => sum + duration, 0) - 0.5 * (options.durations.length - 1);
      await runRenderCommand(args, outputDuration, (progress) => {
        publishMerge(merge, `Menerapkan crossfade... ${Math.floor(progress)}%`, 75 + (progress / 100) * 24, "merging");
      });
    }
    const stat = await fs.stat(outputPath);
    if (stat.size === 0) throw new Error("Hasil merge kosong.");
    merge.size = stat.size;
    publishMerge(merge, "Kompilasi selesai dan siap diunduh.", 100, "completed");
  } catch (error) {
    merge.error = error.message || "Penggabungan klip gagal.";
    publishMerge(merge, merge.error, merge.progress, "failed");
    await fs.rm(outputPath, { force: true });
  } finally {
    await fs.rm(mergeTempDir, { recursive: true, force: true });
  }
}

app.post("/api/merge-clips", async (req, res, next) => {
  try {
    const body = req.body || {};
    if (!Array.isArray(body.clips) || body.clips.length < 2 || body.clips.length > 30) {
      throw badRequest("Merge membutuhkan 2-30 klip.");
    }
    const clipKeys = body.clips.map((clip) => clip?.clipKey);
    if (clipKeys.some((key) => typeof key !== "string") || new Set(clipKeys).size !== clipKeys.length) {
      throw badRequest("Daftar klip merge memiliki pilihan yang tidak valid atau duplikat.");
    }
    if (!["hardCut", "crossfade"].includes(body.transition)) throw badRequest("Pilih transisi hard cut atau crossfade.");
    const titleMode = body.titleMode || "individual";
    if (!["individual", "main"].includes(titleMode)) throw badRequest("Mode judul kompilasi tidak valid.");
    const clips = [];
    for (const clipBody of body.clips) clips.push(await createRenderOptions(clipBody));
    const durations = clips.map((clip) => clip.trimEnd - clip.trimStart);
    if (body.transition === "crossfade" && durations.some((duration) => duration <= 0.5)) {
      throw badRequest("Setiap klip harus lebih dari 0,5 detik untuk transisi crossfade.");
    }
    let mainTitle = null;
    if (titleMode === "main") {
      const input = body.mainTitle && typeof body.mainTitle === "object" ? body.mainTitle : {};
      mainTitle = {
        enabled: input.enabled === true,
        text: typeof input.text === "string" ? input.text.trim() : "",
        preset: input.preset || "viral",
        position: input.position || "top",
        fontSize: Number(input.fontSize ?? 64),
      };
      if (mainTitle.text.length > 500 || !["viral", "redBox", "cleanWhite", "whiteBox"].includes(mainTitle.preset)
        || !["top", "centerTop"].includes(mainTitle.position)
        || !Number.isInteger(mainTitle.fontSize) || mainTitle.fontSize < 28 || mainTitle.fontSize > 120) {
        throw badRequest("Judul utama kompilasi tidak valid.");
      }
      for (const clip of clips) clip.title = mainTitle;
    }
    const id = crypto.randomUUID();
    const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
    const merge = {
      id,
      fileName: `merged_${timestamp}_${id.slice(0, 8)}.mp4`,
      title: titleMode === "main" && mainTitle?.text ? mainTitle.text : `Kompilasi ${clips.length} klip`,
      status: "queued",
      progress: 0,
      message: "Menyiapkan antrean merge...",
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    merges.set(id, merge);
    void performMerge(merge, { clips, durations, transition: body.transition });
    return res.status(202).json({ merge: publicMerge(merge) });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/merges/:mergeId", (req, res) => {
  const merge = merges.get(req.params.mergeId);
  if (!merge) return res.status(404).json({ error: "Proses merge tidak ditemukan." });
  return res.json(publicMerge(merge));
});

app.get("/api/rendered", async (_req, res, next) => {
  try {
    const rendered = [];
    for (const entry of await fs.readdir(renderedDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^(?:[0-9a-f-]{36}|merged_[0-9]{14}_[0-9a-f]{8})\.mp4$/i.test(entry.name)) continue;
      const filePath = path.join(renderedDir, entry.name);
      const [stat, durationSeconds] = await Promise.all([fs.stat(filePath), getVideoDuration(filePath)]);
      const render = renders.get(path.basename(entry.name, ".mp4"));
      const merge = [...merges.values()].find((item) => item.fileName === entry.name);
      const isMerge = entry.name.startsWith("merged_");
      rendered.push({
        fileName: entry.name,
        title: merge?.title || render?.title || (isMerge ? "Kompilasi klip" : path.basename(entry.name, ".mp4")),
        type: isMerge ? "merge" : "render",
        size: stat.size,
        durationSeconds,
        modifiedAt: stat.mtime.toISOString(),
        previewUrl: `/api/rendered/${encodeURIComponent(entry.name)}`,
        downloadUrl: `/api/rendered/${encodeURIComponent(entry.name)}?download=1`,
      });
    }
    rendered.sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
    return res.json({ rendered });
  } catch (error) {
    return next(error);
  }
});

app.get("/api/rendered/:fileName", async (req, res, next) => {
  try {
    if (!/^(?:[0-9a-f-]{36}|merged_[0-9]{14}_[0-9a-f]{8})\.mp4$/i.test(req.params.fileName)) {
      return res.status(400).json({ error: "Nama file render tidak valid." });
    }
    const filePath = path.resolve(renderedDir, req.params.fileName);
    if (!filePath.startsWith(`${path.resolve(renderedDir)}${path.sep}`)) return res.status(400).json({ error: "Jalur file render tidak valid." });
    await fs.access(filePath);
    if (req.query.download === "1") return res.download(filePath, req.params.fileName);
    return res.type("video/mp4").sendFile(filePath);
  } catch (error) {
    return next(error);
  }
});

app.delete("/api/rendered/:fileName", async (req, res, next) => {
  try {
    if (!/^(?:[0-9a-f-]{36}|merged_[0-9]{14}_[0-9a-f]{8})\.mp4$/i.test(req.params.fileName)) {
      return res.status(400).json({ error: "Nama file render tidak valid." });
    }
    const activeRender = [...renders.values()].some((render) => render.status === "rendering" && `${render.id}.mp4` === req.params.fileName);
    const activeMerge = [...merges.values()].some((merge) => ["rendering", "merging"].includes(merge.status) && merge.fileName === req.params.fileName);
    if (activeRender || activeMerge) return res.status(409).json({ error: "File tersebut sedang diproses dan belum dapat dihapus." });
    const filePath = path.resolve(renderedDir, req.params.fileName);
    await fs.rm(filePath);
    const renderId = path.basename(req.params.fileName, ".mp4");
    renders.delete(renderId);
    for (const [id, merge] of merges) if (merge.fileName === req.params.fileName) merges.delete(id);
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

async function directorySize(directory) {
  let total = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const filePath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += await directorySize(filePath);
    else if (entry.isFile()) total += (await fs.stat(filePath)).size;
  }
  return total;
}

async function removeSourceVideos(directory) {
  let removed = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
    const filePath = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) removed += await removeSourceVideos(filePath);
    else if (entry.isFile() && allowedVideoExtensions.has(path.extname(entry.name).toLowerCase())) {
      await fs.rm(filePath);
      removed += 1;
    }
  }
  return removed;
}

app.get("/api/storage", async (_req, res, next) => {
  try {
    const [downloads, clips, temp, assets, rendered] = await Promise.all(
      [downloadDir, clipsDir, tempDir, assetsDir, renderedDir].map(directorySize),
    );
    res.json({ total: downloads + clips + temp + assets + rendered, downloads, clips, temp, assets, rendered });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/storage/sources", async (_req, res, next) => {
  try {
    if ([...jobs.values()].some((job) => ["queued", "downloading", "transcribing", "analyzing", "extracting"].includes(job.status))
      || [...renders.values()].some((render) => ["queued", "rendering"].includes(render.status))) {
      return res.status(409).json({ error: "Tunggu sampai pekerjaan video dan render selesai sebelum menghapus sumber." });
    }
    const deleted = await removeSourceVideos(downloadDir);
    for (const job of jobs.values()) {
      if (job.sourceVideo) {
        job.sourceVideo = null;
        publish(job, "Video sumber mentah dihapus.", job.progress, job.status);
      }
      if (job.subtitlePath) {
        await fs.rm(job.subtitlePath, { force: true });
        job.subtitlePath = null;
      }
    }
    res.json({ ok: true, deleted });
  } catch (error) {
    next(error);
  }
});

app.delete("/api/storage/cache", async (_req, res, next) => {
  try {
    if ([...jobs.values()].some((job) => ["queued", "downloading", "transcribing", "analyzing", "extracting"].includes(job.status))
      || [...renders.values()].some((render) => ["queued", "rendering"].includes(render.status))
      || [...merges.values()].some((merge) => ["queued", "rendering", "merging"].includes(merge.status))) {
      return res.status(409).json({ error: "Tunggu sampai semua pekerjaan video, render, dan merge selesai sebelum membersihkan cache." });
    }
    for (const directory of [downloadDir, clipsDir, tempDir, assetsDir, renderedDir]) {
      const children = await fs.readdir(directory);
      await Promise.all(children.map((child) => fs.rm(path.join(directory, child), { recursive: true, force: true })));
    }
    jobs.clear();
    renders.clear();
    merges.clear();
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

const distDir = path.join(rootDir, "dist");
try {
  await fs.access(distDir);
  app.use(express.static(distDir));
  app.get("*", (_req, res) => res.sendFile(path.join(distDir, "index.html")));
} catch {
  app.get("/", (_req, res) => res.status(200).send("Clipper Yuk API is running. Start Vite with npm run dev."));
}

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) {
    const message = error.code === "LIMIT_FILE_SIZE" ? "Ukuran file maksimal 5 GB." : error.message;
    return res.status(400).json({ error: message });
  }
  const status = Number.isInteger(error.status) ? error.status : 500;
  return res.status(status).json({ error: error.message || "Terjadi kesalahan server." });
});

const port = Number(process.env.PORT || 3001);
app.listen(port, "0.0.0.0", () => {
  console.log(`Clipper Yuk API listening on http://0.0.0.0:${port}`);
});
