# Clipper Yuk

Clipper Yuk is a local-first video clipping workspace. It downloads YouTube videos (up to 720p) or accepts MP4/MKV uploads, analyzes timestamped subtitles with an OpenAI-compatible chat-completions API, and extracts selected clips with FFmpeg stream copy.

## Requirements

- Ubuntu Linux (GitHub Codespaces is supported)
- Node.js 20 or newer and npm
- An OpenRouter account or another OpenAI-compatible API account

## Start

```bash
chmod +x setup.sh
./setup.sh
npm install
npm run dev
```

Open the Vite URL shown in the terminal (normally http://localhost:5173). The Express API listens on port 3001. `setup.sh` installs `ffmpeg` through Ubuntu's package manager when missing and downloads the latest `yt-dlp` Linux binary into `~/.local/bin` when missing.

Configure an API profile from **API Settings & Storage**. Profiles and their API keys are stored in this browser's local storage. Keys are sent only to this local Express server when testing or starting a job, and are not written to server-side configuration or logs. For an OpenAI-compatible provider, enter its API base URL and model identifier.

The static frontend is published at https://ucokbeibeh18-netizen.github.io/clipperyuk/ by the GitHub Pages Actions workflow. GitHub Pages cannot run the Express API, FFmpeg, uploads, downloads, or AI jobs; use the Codespaces instructions above for the complete application.

## Production pages

The left navigation keeps the app on one active page at a time:

1. **Input & AI Finder** downloads/uploads a source video, analyzes its subtitle transcript in 30-minute chunks, and extracts selected AI recommendations.
2. **Studio Editor 9:16** stores trim, layout, title, and subtitle settings per clip in browser local storage. It renders vertical MP4 files at 1080×1920, 30 fps, with AAC audio at 44.1 kHz.
3. **Batch & Merge Studio** filters and selects extracted clips, runs batch renders sequentially, and builds ordered compilations. Hard-cut merges use FFmpeg's concat demuxer with stream copy; crossfades re-encode the combined output. Completed files appear in the render gallery with preview, download, and delete actions.
4. **API Settings & Storage** manages API profiles and workspace disk usage.

Batch queue cancellation stops future queue items after the current FFmpeg render completes. The merge process renders normalized temporary segments under `workspace/temp`, joins them, then removes its temporary directory. Rendered videos remain in `workspace/rendered` until deleted or the workspace cache is cleared.

## Processing notes

- Video and subtitle files are stored under `workspace/`; use Storage Manager to remove source videos or clear cached files.
- Captions are grouped into timestamp-based 30-minute analysis windows. When no subtitle is available, the server attempts audio transcription using the configured model's `/audio/transcriptions` endpoint. Providers that do not support transcription return a visible error.
- Smart-cut output uses FFmpeg `-c copy`; clip boundaries can therefore vary slightly to align with nearby keyframes.
- Jobs and their live progress are held in server memory. Keep the server running while a job is in progress.
- You are responsible for ensuring that you have permission to download, process, and redistribute the source video and its clips.

## Commands

- `npm run dev`: start Express and Vite together
- `npm run build`: build the frontend for production
- `npm test`: run backend utility tests

For production, build the frontend with `npm run build` and start the API with `npm start`. The API serves the built frontend when `dist/` exists.
