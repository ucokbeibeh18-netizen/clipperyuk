import dns from "node:dns/promises";
import net from "node:net";

export function timestampToSeconds(value) {
  const match = String(value).trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[,.](\d{1,3}))?$/);
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = Number((match[4] ?? "0").padEnd(3, "0")) / 1000;
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds + fraction;
}

export function secondsToTimestamp(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error("Timestamp must be a non-negative number.");
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remaining = total % 60;
  return [hours, minutes, remaining].map((part) => String(part).padStart(2, "0")).join(":");
}

export function parseSubtitle(content) {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r/g, "");
  const blocks = normalized.split(/\n{2,}/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const timingLine = lines.find((line) => line.includes("-->"));
    if (!timingLine) continue;
    const [rawStart, rawEnd] = timingLine.split("-->").map((part) => part.trim().split(/\s+/)[0]);
    const start = timestampToSeconds(rawStart);
    const end = timestampToSeconds(rawEnd);
    if (start === null || end === null || end <= start) continue;
    const timingIndex = lines.indexOf(timingLine);
    const text = lines.slice(timingIndex + 1).join(" ").replace(/<[^>]*>/g, "").trim();
    if (text) cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export function splitTranscriptIntoChunks(cues, durationSeconds, chunkSeconds = 1800) {
  const chunks = [];
  const count = Math.ceil(durationSeconds / chunkSeconds);
  for (let index = 0; index < count; index += 1) {
    const start = index * chunkSeconds;
    const end = Math.min(durationSeconds, start + chunkSeconds);
    const text = cues
      .filter((cue) => cue.end > start && cue.start < end)
      .map((cue) => `[${secondsToTimestamp(cue.start)}] ${cue.text}`)
      .join("\n");
    chunks.push({ index, start, end, text });
  }
  return chunks;
}

export function completionEndpoint(baseUrl) {
  const parsed = new URL(baseUrl);
  const path = parsed.pathname.replace(/\/+$/, "");
  if (path.endsWith("/chat/completions")) return parsed.toString();
  if (path.endsWith("/v1") || path.endsWith("/api/v1")) {
    parsed.pathname = `${path}/chat/completions`;
  } else if (parsed.hostname.toLowerCase() === "openrouter.ai") {
    parsed.pathname = `${path}/api/v1/chat/completions`;
  } else {
    parsed.pathname = `${path}/v1/chat/completions`;
  }
  return parsed.toString();
}

export function transcriptionEndpoint(baseUrl) {
  const parsed = new URL(baseUrl);
  const path = parsed.pathname.replace(/\/+$/, "");
  const basePath = path.replace(/\/(?:chat\/completions|completions)$/, "");
  if (basePath.endsWith("/v1") || basePath.endsWith("/api/v1")) {
    parsed.pathname = `${basePath}/audio/transcriptions`;
  } else if (parsed.hostname.toLowerCase() === "openrouter.ai") {
    parsed.pathname = `${basePath}/api/v1/audio/transcriptions`;
  } else {
    parsed.pathname = `${basePath}/v1/audio/transcriptions`;
  }
  return parsed.toString();
}

function isPrivateAddress(address) {
  if (net.isIPv4(address)) {
    const [a, b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const normalized = address.toLowerCase();
  return normalized === "::1" || normalized === "::"
    || normalized.startsWith("fc") || normalized.startsWith("fd")
    || normalized.startsWith("fe8") || normalized.startsWith("fe9")
    || normalized.startsWith("fea") || normalized.startsWith("feb")
    || normalized.startsWith("::ffff:127.") || normalized.startsWith("::ffff:10.")
    || normalized.startsWith("::ffff:192.168.");
}

export async function validatePublicHttpUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Base URL harus berupa alamat URL yang valid.");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Base URL harus menggunakan HTTP/HTTPS tanpa kredensial di URL.");
  }
  if (url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname.endsWith(".local")) {
    throw new Error("Base URL lokal tidak diizinkan.");
  }
  if (net.isIP(url.hostname)) {
    if (isPrivateAddress(url.hostname)) throw new Error("Base URL ke jaringan privat tidak diizinkan.");
    return url;
  }
  let addresses;
  try {
    addresses = await dns.lookup(url.hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("Host Base URL tidak dapat ditemukan.");
  }
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error("Base URL mengarah ke jaringan privat yang tidak diizinkan.");
  }
  return url;
}

export function parseDurationRange(value) {
  const match = String(value).trim().match(/^(\d{1,3})\s*-\s*(\d{1,3})$/);
  if (!match) throw new Error("Durasi klip harus menggunakan format seperti 30-60 detik.");
  const min = Number(match[1]);
  const max = Number(match[2]);
  if (min < 5 || max > 300 || min > max) {
    throw new Error("Durasi klip harus berada di antara 5-300 detik dan nilai minimum tidak boleh melebihi maksimum.");
  }
  return { min, max };
}
