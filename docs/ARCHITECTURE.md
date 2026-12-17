# Architecture (v0.1)

```text
Browser (public/index.html + public/styles/app.css)
    ↳ public/assets/app.js (built from src/client/*.jsx)
    ↳ POST /api/analyse   GET /api/demo   GET /api/lower-videos   POST /api/clips/download
Express server (src/server.js → src/app.js)
    ↳ ClipDiscoveryService
         ↳ parseYouTubeVideoId (strict allowlist; canonical ID only)
         ↳ YtDlpClient (spawn local yt-dlp, no shell, discovery does not download media)
         ↳ normaliseHeatmap / selectTopClips (pure deterministic ranking)
         ↳ YouTubeCommentsClient (optional official public commentThreads API)
           or yt-dlp comments fallback (bounded)
         ↳ extractTimestamps / selectTimestampComments (pure ranking)
    ↳ JSON response with video, clips, comments, provenance, warnings
    ↳ ClipDownloadService (individual download icons and approved-batch export)
         ↳ validate YouTube ID and finite range, maximum 30 seconds
         ↳ yt-dlp --download-sections + FFmpeg, MP4 up to 720p
         ↳ temporary MP4 attachment; delete job directory after transfer/failure
```

## Clip algorithm

1. Read heatmap bins (`start_time`, `end_time`, `value` in [0,1]) as *relative* replay intensity.
2. Build candidate 25-second windows at bucket boundaries, boundaries shifted back by the window length, and bucket centres (clamped to video length). Recompute intensity over the full window rather than extending shorter winners.
3. Score a window using overlap-weighted average intensity of heatmap bins.
4. Sort candidates by intensity and greedily choose the first five **non-overlapping** windows; return fewer if insufficient usable data.
5. Never infer counts from intensity. Missing heatmaps return an empty clip list plus a warning.

## Smart ending

`React smartEnding → POST /api/analyse → ClipDiscoveryService → suggestSmartEnding → cached decision or pending ending`. The option defaults on in the UI/API; disabling it rebuilds fixed 25-second windows and clears approvals on success. Analysis does no media acquisition or transcription. Metadata and comments start concurrently, with a 22-second metadata limit inside an overall 25-second analysis deadline. The six-second initial comment wait does not cancel retrieval: bounded background jobs can continue for 45 seconds. Metadata failures return an actionable error. Metadata/comments have a bounded five-minute cache. Response timings, `Server-Timing` and structured logs separate overlapping stages. The offline demo remains synthetic and requires no media.

The pure domain rule checks covered one-second samples with a three-second moving average, using a 25-second target and 15–30 second bounds. A weak final run below 40% of the smoothed clip peak must persist for at least three seconds after both the peak and minimum length. Temporary dips that recover before the target end do not shorten the clip. Flat, missing, overlapping or gapped evidence preserves the target. If the final three seconds remain above 60% of the peak, consecutive strong samples can extend the end to 30 seconds. These are replay-interest heuristics, not owner retention statistics. A near-25-second average is a target, not a guarantee.

Selecting a changed clip calls `POST /api/clips/refine-ending` with a server-issued token. At most 512 token contexts live for 30 minutes; clients cannot supply paths, download URLs or arbitrary analysis ranges. The service checks a 24-hour decision cache before downloading. `AudioExcerptService` requests only `bestaudio` for up to 12 seconds (eight before/four after the suggested end), reusing cached extractor metadata via `--load-info-json`. It does no video encoding/keyframe forcing. FFmpeg creates 16 kHz mono PCM; a 24-hour audio cache prevents duplicate downloads. Two bounded audio jobs can overlap one queued speech worker. Temp directories are checked before recursive cleanup.

`TranscriptionWorker` talks JSON-lines over private stdin/stdout to `transcribe_worker.py`, with one CPU/int8 model held in memory. Startup warms the model without delaying HTTP listening. CLI setup and the worker share `transcription_core.py`; the original audio-hash transcript cache and export caption path remain supported. No Python network listener or new package is added. Cancellation/timeout kills an active worker; it restarts on the next job. A cancelled queued job leaves other jobs intact.

Excerpt word times are offset back to the full source timeline before `snapSmartEnding` chooses a sentence/pause within 1.5 seconds, otherwise a word end, bounded by minimum length, the peak and the next replay clip's start. A separate 25-second budget returns a labelled, unchanged heatmap ending if speech is unavailable. The client disables approval/download while pending, deduplicates selected-clip requests and rejects stale or approved-clip updates. Re-analysis cancels old requests. No approved ending is silently changed. Final timings/decisions enter JSON/ZIP manifests; short-lived tokens are excluded. Comment windows respect explicit server end timestamps. Actual media may include up to one second of frame/container padding around a 30-second export selection.

## Comments algorithm

`commentsStatus` distinguishes `loading`, `ready` and `unavailable`. If retrieval exceeds the initial wait, analysis returns a server-held comment-context token. `GET /api/analyses/:token/comments` returns 202 while pending and a timestamp-card/source/warning patch when ready; `POST` retries comments only. Up to two background retrievals run concurrently, reused by video ID, with bounded queues/maps and 30-minute context expiry. Keyless extraction has an independent 45-second process limit; official API pages have a 15-second request limit inside the background budget. Shutdown aborts active jobs. Failed jobs are not reused as successful empty samples. Comments arriving later receive their own Smart ending registration without re-registering replay clips.

`CommentUpdates` polls every two seconds, cancels on new analysis/unmount and ignores stale-video responses. Merging touches only comments, comment provenance/warnings and loading state; replay refinements and approvals remain intact. Approved comment timings are preserved. Missing heatmaps do not prevent timestamp-comment cards. The UI offers a comments-only retry on failure and never describes a pending/failed request as a successful sample containing no timestamps.

The client normalises replay and comment candidates with `getReviewClips`. Comment cards follow replay cards and retain their distinct evidence source, first-sentence excerpt and original comment metadata. Their windows start at the mentioned timestamp and target 25 seconds, with optional Smart ending adjustments or a shorter video-end boundary. Both sources share card selection, approvals, manifest export and the MP4 download route; if no replay clips exist, the first comment clip is selected automatically. Timestamp-comment clips are recommendations from comments, not verified heatmap winners. Clip cards and the YouTube embed use whole seconds for display and preview. Exports and uploads retain the exact reviewed boundaries.

- Use official `commentThreads.list(part=snippet, order=relevance, textFormat=plainText)` if `YOUTUBE_API_KEY` exists. Sample is bounded; no OAuth needed.
- Otherwise attempt a bounded `yt-dlp --write-comments` call sorted by top comments; if it fails, still return replay results with a comment warning.
- Parse m:ss/h:mm:ss textual references, validate in-range and reject chapter/index lists.
- Rank by likes within the fetched sample, dedupe near-identical times and take up to three.

## Future plugin-style extension points

- **VideoSelector**: choose video from a channel.
- **MomentCandidateProvider**: YouTube heatmap, public comment clusters, owner retention, transcript candidates.
- **MomentRanker**: calibrate distinct kinds of evidence separately; don't conflate sources.
- **ClipEditor**: FFmpeg crops/subtitles/pitch/effects with deterministic template parameters.
- **UploadQueue**: destination OAuth, job status, idempotency, quota budget, user confirmation.
- **Storage**: saved projects and approval revisions.

## Security and operational constraints

- Optional background music follows `React backgroundMusic → POST /api/clips/download → BackgroundMusicService`. `GET /api/background-music` scans MP3 files directly in `BACKGROUND_MUSIC_DIR` (default `docs/music`), rejects symlink entries and paths outside the canonical root, and exposes IDs/labels/durations only. ffprobe validates audio and caches metadata by path/size/mtime; unreadable MP3s are skipped. Music defaults on. When enabled, a random playable track is chosen before acquisition; an empty library fails early. After all video effects, FFmpeg copies the finished video stream and mixes original audio with looped music starting at the track's 12-second mark at a uniform 36% volume, limits peaks and fades music over the last second. Probing the finished timeline covers tape slowdown and music uses the same local resampler and source timeline as the original audio; silent sources receive music alone. No extra video encode or dependency is added. `X-Background-Music` and ZIP selections record the chosen track, volume and duration. The same cancellation, cleanup and final size limit cover mixing.

- `LowerVideoLibrary` scans `LOWER_VIDEOS_DIR` (default `docs/vids`) plus the three known category subfolders. Root videos belong to Minecraft Parkour. ffprobe metadata is cached against path/size/mtime; unreadable videos are skipped. The public catalogue exposes hashed relative-path IDs, never absolute paths. Only IDs resolve to media, with realpath containment and symlink-entry rejection. Random uses a shuffled rotation before repeating. The compact UI loads/rescans the catalogue; enabling the lower panel forces Shorts, while tape slowdown is enabled by default independently.
- Lower-video exports place the sharp main source over blur in a 720×832 upper panel and centre-crop the secondary input into 720×448 below it. For all Shorts exports, `SHORTS_FOREGROUND_ZOOM=1.35` scales the foreground beyond its fitted size, then centre-crops to the available panel; a 16:9 source appears about 35% taller with about 13% removed from each side. FFmpeg loops the secondary input, resets its timestamps to normal 30 fps and trims it to the final duration; only main/tape audio is mapped. Captions are rendered last with their baseline above the divider. All four effects default on and share one final encode. The download response's `X-Lower-Video` header records the chosen ID/category/start offset/duration; batch code writes that metadata into each manifest selection and records foreground zoom in `outputFormat`.

- Shorts export passes the boolean `shorts` flag through the same individual/batch route. `ShortsExportService` and `TapeSlowdownService` share `buildVideoFilterGraph`: apply timing first, compose a cropped/blurred/darkened background with the zoomed and centre-cropped foreground, then burn ASS captions. Output is 720×1280, square pixels, H.264/yuv420p and AAC, with a 30 fps video timeline. Portrait captions use 12% horizontal/16% bottom margins, or a baseline above the lower-panel divider. With tape enabled, the original speech is transcribed and cue times remapped before one combined FFmpeg video render. Shorts-only exports do not require Python or models. ZIP manifests record zoom and target geometry. Existing cancellation, size limits and job cleanup also cover the portrait render.

- There is no application-level CPU percentage or RAM ceiling. Whisper is CPU/int8 with four inference threads; FFmpeg has automatic threading and no explicit thread limit. No GPU encoder or CUDA inference is configured. The one-export-at-a-time guard, 180-second acquisition/300-second render timeouts and 50 MB file limit bound jobs, not hardware utilisation.

- Tape slowdown follows `React tapeSlowdown → POST /api/clips/download → ClipDownloadService → TapeSlowdownService`. ffprobe reads actual source duration `D`; onset `a=0.5D`, ramp length `R=0.5D`. Before onset, speed is 1 and output time `u(t)=t`. Afterwards speed is `s(t)=1−0.4(t−a)/R` and output time `u(t)=a−R/0.4·ln(s(t))`. Output length is about `1.13853203D`. The Python helper receives `--start-fraction` from the JS plan, decodes with PyAV and uses the matching inverse clock: `t(u)=u` through onset, then `t(u)=a+R/0.4·(1−exp(−0.4(u−a)/R))`. A 32-tap Lanczos-windowed sinc resampler processes bounded blocks; stereo channels use identical sample positions. FFmpeg applies the piecewise video `setpts` curve and muxes AAC; subtitle cues use the same map. The lower input remains at normal speed. All effects share one final video encode. Batch manifests record onset/final speed, and cancellation/cleanup are unchanged. No additional dependencies are downloaded.

- Optional subtitle rendering runs after clip acquisition and before attachment delivery. `LocalSubtitleService` invokes `scripts/transcribe.py` in the isolated `.venv-subtitles` environment. faster-whisper uses CPU/int8, word timestamps, VAD and local-only model loading; only `npm run setup:subtitles` downloads weights. Decoded audio/model/language hashes key the local JSON transcript cache. The domain module validates times, clamps to clip duration, groups phrases and escapes ASS control syntax; FFmpeg burns fixed-name `captions.ass` into a temporary H.264 MP4. Source, transcript copy, ASS and render are cleaned together. Persistent model/transcript caches are gitignored. Subtitle setup failures are detected before media acquisition; no-speech errors never silently return raw video. Both download modes pass an explicit boolean option; the batch manifest records it.

- The batch button snapshots approved replay/comment windows and calls the existing download route sequentially. The client packages the resulting MP4 blobs and a JSON manifest into one stored ZIP. It uses the same abort controller as individual downloads, prevents concurrent download actions in the UI, and saves the ZIP only after every approved clip succeeds. No upload API is called.

- Test downloads use fixed argument arrays with local yt-dlp configuration ignored, an isolated temporary directory, one preparation at a time, a 180-second process timeout and a 50 MB response limit. Client disconnect/cancellation stops the process tree and cleans temporary files. FFmpeg can be configured with `FFMPEG_PATH`; missing tools produce actionable UI errors.

- The server binds to `127.0.0.1`, and only YouTube video IDs validated in the domain module reach a subprocess/network URL.
- External process is invoked with a fixed argument array, `shell:false`, 12 MB output limit and a configurable timeout.
- API credentials stay in `.env` on the server. Frontend receives only public fields and source links.
- `.env` and generated bundles are gitignored; AI titles use the OpenAI Responses API with text only.
- Tests use fakes/offline fixtures; live extraction is inherently susceptible to YouTube site changes, blocks and rate limiting.

## AI titles

`src/ai/models.js` holds task profiles; `src/ai/openAI.js` wraps the Responses API with injectable fetch, server-only credentials, a 20-second timeout, explicit errors, no automatic retries and `store:false`. `ClipTitleService` uses bounded comment text or local selected-window transcription plus up to 160 characters of the YouTube video title as background context (also included in cache identity), validates plain 1–7-word / 64-character output, and caches up to 256 results. UI approval requests are serialized and aborted on analysis changes. Failed titles remain unapproved with a retry message. Exports validate titles again and add a safe ASS overlay within the shared Shorts/tape render. The foreground reserves a 160-pixel top band; titles wrap to at most three lines. Batch manifests retain titles.


### Approval and export reuse

Without a comment, approval downloads the selected source window and invokes local transcription once. `LocalSubtitleService` persists the full word-timed transcript in `.cache/clip-transcripts`, keyed by video ID, exact start/end, model and language, with atomic writes and concurrent request deduplication. Title generation uses a bounded excerpt of that transcript plus the source video title. With a comment, the title uses comment text and transcription is deferred until subtitles are first exported. Both paths save the resulting transcript for future exports. Different windows/settings have different cache keys; malformed or missing cache files are rebuilt.

The single AI response is normalized locally (remove labels/markup/emoji, normalize whitespace and punctuation, shorten to seven words/64 characters). If it has no usable words, a bounded source-content phrase is used. Strict validation remains at the UI/export boundary. No repair call is sent to OpenAI. The successful title is retained in the title service's bounded cache and the UI, and passed to individual/batch exports. The title cache lives for the server session; transcript files survive restarts until removed. Network/provider failures can be retried because no title has been successfully obtained.

Export still acquires source media for rendering, but caption preparation looks up the exact-window transcript before calling the speech worker. ASS captions are rebuilt for the chosen layout and remapped for tape slowdown from saved word times. This is rendering, not repeat transcription. Early Smart-ending checks remain separate short excerpts with their own cache; they do not transcribe the entire approved clip.


### Shared AI budget and title caps

`OpenAIClient.ask` is the common entry point for current and future text/reasoning tasks. It calls the Responses input-token counting endpoint with the model, instructions, input and reasoning settings. Title profiles specify a 450-token maximum and a 350-token target, including their 48-token output allowance. When needed, the title service's shortening callback trims video-title and clip-content fields while preserving labels, and the client recounts (at most six reductions). Unverifiable or oversized requests fail before generation. Generation uses GPT-5.4 with reasoning disabled for titles; other task profiles can choose their own reasoning/output settings while sharing the daily budget.

`TokenBudget` persists daily used tokens and outstanding reservations in `.local/ai-usage.json`. It reserves counted input plus maximum output before every generation, enforcing a shared 200,000-token UTC-day ceiling. Responses settle with actual total token usage, including incomplete responses. Errors or absent usage retain the full reservation, so cancellation/crashes cannot silently refund potentially spent tokens. A late settlement updates the original reservation's day. Atomic replacement, a process lock and a per-ledger promise queue protect concurrent writers. A damaged ledger or busy/stale lock fails closed. Future services must use `OpenAIClient`; external account activity is outside this app's ledger. Token-count calls do not generate titles, and title-cache hits skip the AI client entirely.


Title overlays probe the source dimensions to calculate the actual blurred area above the unchanged foreground. `fitTitleLayout` evaluates one-, two- and three-line word breaks, choosing the largest font that fits conservative Arial Bold glyph widths and padded vertical bounds. Text is centered in that area with explicit ASS positioning. Missing media dimensions fall back to the guaranteed 160-pixel reserved band.


## Intro overlay

`React intro → POST /api/clips/download → IntroService`. The UI option defaults on; internal raw-media requests used for title transcription leave it off. `IntroService` scans `INTRO_DIR` (default `docs/intro`), accepts WAV/MP3/M4A/AAC/OGG/FLAC audio and PNG/JPEG/WebP images, prefers `introLogo.*`, validates streams with ffprobe, and skips symlink entries, out-of-root paths, invalid media, audio over 60 seconds, oversized images and files over 20 MB. Metadata is cached by path/size/mtime. Audio selection uses an in-memory shuffled deck and avoids repeating the last item at a cycle boundary. An incomplete library fails before media acquisition with an actionable error.

The intro is a final overlay after the existing clip effects and background music. FFmpeg preserves image transparency, fits it within 75% of the output width / 70% of its height, centres it and applies 0.2-second fade-in / 0.25-second fade-out. Both logo visibility and intro audio are limited to the shorter of the audio duration and the finished clip duration; the source keeps playing underneath. Intro audio is mixed at normal speed with a 1.25× gain, existing audio and peak limiting. A per-frame volume expression reduces the underlying audio (including already-mixed background music) to 20% until the intro ends, then restores its pre-intro level. The 20% factor is recorded as `underlyingVolumeDuringIntro` in intro metadata. Intro audio is padded with silence for silent clips. This final stage re-encodes video as H.264/AAC and uses the same cancellation, timeout, temporary-directory cleanup and final 50 MB validation. It does not change approval times or require title generation/transcription again. `X-Clip-Intro` carries only labels/IDs/duration/fades; batch downloads preserve it in `selections.json`.


## Shared video discovery

`VideoDiscoveryService` owns YouTube search, batched details, English-audio/duration filtering, ranking, cancellation and a five-minute/64-entry in-memory cache. `CategoryVideosService` validates category selections and delegates to the shared service. Keyword searches use `GET /api/discovery/search?q=...&days=7`; input is normalized, limited to 100 characters and validated with the shared 1/7/30-day period rules before any upstream work. Both paths request up to 50 candidates ordered by views and hydrate details in one request. Cache keys separate categories, query text and periods; failures and cancelled requests are not cached.

`KeywordSearchForm` submits to an encoded `#/search?q=...&days=...` route without fetching as the user types. `KeywordSearchPage` uses the same request lifecycle as category discovery and renders the existing video table, with local sorting by views or average views/hour. Leaving or changing a search cancels its request and prevents late results from replacing the active page. Video titles use the existing clip-workspace route. Heatmaps and SponsorBlock are checked later by clip discovery, rather than during keyword searches.


## Clip transfer

The POST download endpoint delivers `application/octet-stream` to the fetch client, which creates a `video/mp4` Blob for individual downloads or ZIP assembly. `transferClip` reads the completed file through one handle before success headers, rejects empty/files over 50 MB, bounds its buffer to the validated size, sends an explicit content length, and waits for response completion before export cleanup. This adds up to 50 MB of memory per concurrent transfer. A premature response close is reported separately from preparation failure. Terminal diagnostics record prepared/sent byte counts; the client rejects incomplete bodies. This hardens delivery but does not identify browser/extension/network causes of a rejected response.


### Prepared MP4 recovery

UI export requests opt into recovery using `X-Clip-Recovery: true`. After rendering, the server retains the prepared MP4 and sends an opaque `X-Clip-Recovery-URL` in the response headers. If response-body reading fails, the UI exposes that same-origin URL as a native browser download link; this avoids another render and bypasses client Blob reading for that file. A failed batch offers recovery for the failing MP4, not a completed ZIP. `PreparedClipStore` retains at most eight exports for five minutes (up to 400 MB on disk), evicts inactive entries, and pins active transfers until release. Expired links return 410. Shutdown and expiry clean up retained temporary files. Non-opted-in API calls keep immediate post-transfer cleanup.
