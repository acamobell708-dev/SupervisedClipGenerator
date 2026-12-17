# SupervisedClipGenerator

A local React + Express app that helps you find, review and export clips from public YouTube videos. Browse popular videos by category or paste a video URL, review suggested moments, then download the clips you approve.

## Features

- **Keyword search:** search a topic or creator on submission, choose the last day/week/month, and sort matching videos by total views or average views per hour. Results reuse the category filters and open the clip workspace when clicked.
- **Category discovery:** on-demand tables for the last day, week or month, ranked by average views per hour since upload. Recommendations require English audio metadata and a duration longer than three minutes.
- **Clip suggestions:** up to five replay-intensity moments and three suggestions from timestamped comments.
- **Smart endings:** targets 25-second clips, usually within 15–30 seconds, with local speech-boundary checks on selection.
- **Sponsor filtering:** excludes known SponsorBlock sponsor segments and the following 10 seconds from replay candidates before selecting the top five.
- **Review and export:** YouTube previews, temporary approvals, individual MP4 downloads, approved-clip ZIPs and timestamp JSON export. Approved clips can also upload to a connected YouTube channel using their generated titles.
- **Video effects:** local white subtitles, gradual tape slowdown, portrait Shorts layout and optional lower video footage.
- **Audio and branding:** optional background music, shuffled intro audio and a fading logo overlay. Underlying audio drops to 20% during the intro, then returns to its previous level.
- **Optional AI titles:** generates short titles on approval using OpenAI. An offline demo is also available.

## Setup

1. **Install the prerequisites** and make their commands available on PATH:
   - Node.js 22 or 24, npm and Git.
   - [yt-dlp](https://github.com/yt-dlp/yt-dlp#installation) for video discovery/downloads.
   - [FFmpeg and ffprobe](https://ffmpeg.org/download.html), including libass and libx264 support, for exports.
   - Python 3.10–3.12 for local subtitles, speech checks and tape slowdown.

2. **Clone the repository and install dependencies:**

   ```sh
   git clone https://github.com/acamobell708-dev/SupervisedClipGenerator.git
   cd SupervisedClipGenerator
   npm ci
   ```

3. **Copy `.env.example` to `.env`** and configure the features you want:

   | Setting | When needed |
   | --- | --- |
   | `YOUTUBE_API_KEY` | Category and keyword discovery; also improves public comment retrieval. Enable YouTube Data API v3 in your Google Cloud project and create an API key. |
   | `OPENAI_API_KEY` | Optional paid AI titles. |
   | `YT_DLP_PATH`, `FFMPEG_PATH`, `FFPROBE_PATH` | Custom executable paths if the tools are not on PATH. |

   Direct URL discovery works without API keys. Other settings and library paths are documented in [.env.example](.env.example).

4. **Prepare local processing and optional media:**

   ```sh
   npm run setup:subtitles
   ```

   This creates an isolated Python environment and downloads the speech model; the first setup needs internet. To skip it, disable **White subtitles** and **Tape slowdown**; speech-ending checks may remain labelled estimates.

   Add your own media to the folders below, or disable the corresponding options in the UI:

   | Option | Default media folder |
   | --- | --- |
   | Lower video | `docs/vids/minecraft-parkour`, `docs/vids/endless-runner` or `docs/vids/satisfying` |
   | Background music | MP3 files directly in `docs/music` |
   | Intro | Audio files and `introLogo.png` in `docs/intro` |

   Several options default on. **Turn off AI titles if you have no OpenAI key**, and turn off media options whose libraries are empty. Use the refresh buttons after adding lower videos or music.

5. **Start the app:**

   ```sh
   npm start
   ```

   Open **http://localhost:3000** and keep the terminal running. Browse a category and click a title to start clip discovery, or paste a URL on the starting page. Restart after changing `.env`.

## Test YouTube uploads

1. In the Google Cloud project with YouTube Data API v3 enabled, create or reuse a **Web application** OAuth client. Register the exact redirect URI `http://localhost:3000/auth/google/callback`. If your OAuth consent app is in Testing, add your Google account as a test user.
2. Set `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` and a local `SESSION_SECRET` of at least 32 characters in `.env`. To generate the latter, run `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Restart and open the app at the hostname and port used in the redirect URI.
3. Enable AI titles and approve a clip with footage you have permission to upload. Open **Upload approved clips to YouTube** below **Batch download (ZIP)**. Use **Connect YouTube**, choose the destination channel in Google's sign-in tab, then return to the workspace.
4. Check the channel and titles, keep **Unlisted** selected for your test, and start the upload. You can set a description for all clips. The panel displays a link for each completed upload. Anyone with an unlisted link can watch.

The app renders and uploads one clip at a time. **Retry remaining clips** skips clips with a recorded YouTube video ID. Progress survives restart in `.local/youtube-uploads`; reconnect after restarting to view or retry it. If YouTube can no longer confirm an interrupted upload, check Studio before sending that clip again.

## Important notes

- **Ranking has limits:** replay scores are relative intensity, not view counts or retention. Category rankings estimate popularity among recent uploads, not views gained during the selected period. English filtering relies on metadata. The duration cutoff also excludes standard videos of three minutes or less. Category results are not pre-checked for heatmaps.
- **Sponsor coverage is incomplete:** missing timestamps or API failures can leave sponsors in the results; the UI reports filter status. Timestamped-comment suggestions are not sponsor-filtered.
- **Preview and export differ:** the YouTube player shows the original video without export effects. Source clips are limited to 30 seconds; exports are limited to 50 MB. Approvals are temporary, and batches finish only when every selected clip succeeds.
- **Preview options:** rendered previews and manual caption editing are not implemented.
- **Privacy and costs:** transcription runs locally. AI titles send selected text to OpenAI and incur API charges; the app enforces a shared 200,000-token daily budget. Keep `.env` private and preserve `.local/ai-usage.json` across restarts. YouTube discovery also uses API quota; repeated category/keyword searches reuse a five-minute cache.
- **Troubleshooting:** keep yt-dlp updated. Downloader calls use system certificate trust with HTTPS verification enabled; preparation failures include sanitised tool output. If a download fails, check the app terminal. “Failed to fetch” indicates a connection problem; confirm the local server is running before retrying. If the browser cannot read a completed clip response, use **Download prepared MP4 directly**; it reuses the rendered clip for up to five minutes.
- **Development:** `npm run dev` rebuilds the client; restart after server changes. `npm run check` runs syntax checks, offline tests and the build, matching the existing CI checks. Python must be on PATH for syntax checks.
- Use footage and music you have permission to reuse. Sponsor filtering uses [SponsorBlock community data](https://sponsor.ajay.app/) under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), with an added 10-second ending buffer.

For implementation details, see [Architecture](docs/ARCHITECTURE.md) and [Requirements and roadmap](docs/FUNCTIONAL_REQUIREMENTS.md).
