import React, { useEffect, useRef, useState } from 'react';
import { YouTubeUploadPanel } from './YouTubeUploadPanel.jsx';
import { ClipCard } from './ClipCard.jsx';
import { PreviewPane } from './PreviewPane.jsx';
import { VideoDiscovery } from './VideoDiscovery.jsx';
import { CategoryPage } from './CategoryPage.jsx';
import { KeywordSearchPage } from './KeywordSearchPage.jsx';
import { searchFromHash } from '../domain/videoSearch.js';
import { SponsorFilterStatus } from './SponsorFilterStatus.jsx';
import { clipVideoFromHash } from './clipNavigation.js';
import { categoryFromHash } from '../domain/videoCategories.js';
import { formatTime, formatClipTime, formatCount } from './formatters.js';
import { getReviewClips, selectionManifest, needsEndingCheck, applyRefinedClip, mergeCommentUpdate } from './reviewClips.js';
import { EndingChecks } from './endingChecks.js';
import { CommentUpdates } from './commentUpdates.js';
import { fetchClipBlob, prepareApprovedDownload } from './batchDownloads.js';
import { LOWER_VIDEO_CATEGORIES } from '../domain/lowerVideos.js';
import { AI_LIMITS } from '../ai/limits.js';
import { validateClipTitle } from '../domain/clipTitle.js';

function Symbol({name}) {
  const shapes = {
    spark: <><path d="m12 2 2.2 7.8L22 12l-7.8 2.2L12 22l-2.2-7.8L2 12l7.8-2.2L12 2Z"/></>,
    film: <><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4m-4 6h4m10-6h4m-4 6h4"/></>,
    trend: <><path d="m3 17 6-6 4 4 8-9"/><path d="M16 6h5v5"/></>,
    quote: <><path d="M9 13H5a2 2 0 0 1-2-2V9a4 4 0 0 1 4-4h2v4H7v2h2v7H3"/><path d="M21 13h-4a2 2 0 0 1-2-2V9a4 4 0 0 1 4-4h2v4h-2v2h2v7h-6"/></>,
  };
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>;
}

function saveDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const element = document.createElement('a');
  element.href = objectUrl;
  element.download = filename;
  document.body.appendChild(element);
  element.click();
  element.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

function downloadJson(result, approved) {
  const manifest = selectionManifest(result, approved);
  const blob = new Blob([JSON.stringify(manifest, null, 2)], {type:'application/json'});
  saveDownload(blob, `supervisedclipgenerator-${result.video.id}-selections.json`);
}

export function App() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onNavigate = () => setHash(window.location.hash);
    window.addEventListener('hashchange', onNavigate);
    return () => window.removeEventListener('hashchange', onNavigate);
  }, []);
  const search = searchFromHash(hash);
  if (search) return <ClipWorkspace key={hash} search={search}/>;
  const category = categoryFromHash(hash);
  const video = clipVideoFromHash(hash);
  return <ClipWorkspace key={category?.id || video?.id || 'home'} category={category} initialVideo={video}/>;
}

export function ClipWorkspace({category = null, initialVideo = null, search = null}) {
  const [url, setUrl] = useState(initialVideo?.url || '');
  const analysisController = useRef(null);
  useEffect(() => {
    if (initialVideo) request('/api/analyse', {url: initialVideo.url});
    return () => analysisController.current?.abort();
  }, []);
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [approved, setApproved] = useState(new Set());
  const [aiTitles, setAiTitles] = useState(true);
  const [titleStates, setTitleStates] = useState({});
  const titleControllers = useRef(new Map());
  const titleQueue = useRef(Promise.resolve());
  const titles = Object.fromEntries(Object.entries(titleStates).filter(([, state]) => state.title).map(([id, state]) => [id, state.title]));
  const titleBusy = Object.values(titleStates).some(state => state.loading);
  const [smartEnding, setSmartEnding] = useState(true);
  const [subtitles, setSubtitles] = useState(true);
  const [tapeSlowdown, setTapeSlowdown] = useState(true);
  const [shorts, setShorts] = useState(true);
  const [lowerVideo, setLowerVideo] = useState(true);
  const [lowerVideoId, setLowerVideoId] = useState('random');
  const [lowerCategories, setLowerCategories] = useState(LOWER_VIDEO_CATEGORIES.map(category => ({...category, videos: []})));
  const [libraryStatus, setLibraryStatus] = useState('Loading videos…');
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [intro, setIntro] = useState(true);
  const [backgroundMusic, setBackgroundMusic] = useState(true);
  const [musicStatus, setMusicStatus] = useState('Loading music…');
  const [musicLoading, setMusicLoading] = useState(false);
  const [download, setDownload] = useState({busy: false, message: '', error: false});
  const downloadController = useRef(null);
  const approvedRef = useRef(approved);
  approvedRef.current = approved;
  const endingChecks = useRef(null);
  const commentUpdates = useRef(null);
  if (!commentUpdates.current) commentUpdates.current = new CommentUpdates({onUpdate: patch => {
    setResult(previous => mergeCommentUpdate(previous, patch, approvedRef.current));
    if (patch.timestampComments?.length) setSelected(previous => previous || getReviewClips({video: patch.video, clips: [], timestampComments: patch.timestampComments})[0] || null);
  }});
  if (!endingChecks.current) endingChecks.current = new EndingChecks({isApproved: id => approvedRef.current.has(id), onUpdate: updated => {
    setResult(previous => applyRefinedClip(previous, updated, approvedRef.current));
    setSelected(previous => previous?.id === updated.id ? updated : previous);
  }});
  useEffect(() => () => downloadController.current?.abort(), []);
  useEffect(() => () => {for (const controller of titleControllers.current.values()) controller.abort();}, []);
  useEffect(() => () => endingChecks.current.reset(), []);
  useEffect(() => () => commentUpdates.current.reset(), []);
  useEffect(() => {if (result?.commentsStatus?.state === 'loading') commentUpdates.current.watch(result.commentsStatus.token, result.video);}, [result?.commentsStatus?.token]);
  useEffect(() => {if (selected && result?.status !== 'demo') endingChecks.current.check(selected);}, [selected?.refinementToken]);
  useEffect(() => {const controller = new AbortController(); loadLowerVideos(controller.signal); return () => controller.abort();}, []);
  useEffect(() => {const controller = new AbortController(); loadBackgroundMusic(controller.signal); return () => controller.abort();}, []);

  async function loadBackgroundMusic(signal) {
    setMusicLoading(true);
    try {
      const response = await fetch('/api/background-music', {signal});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to load background music.');
      const count = data.tracks.length;
      setMusicStatus(`${count ? `${count} MP3 track${count === 1 ? '' : 's'} · Starts at 0:12 · 36% music volume throughout · Final fade-out.` : 'Add MP3s to docs/music, then refresh.'}${data.warnings?.length ? ` ${data.warnings.length} unreadable file(s) skipped.` : ''}`);
    } catch (err) {if (err.name !== 'AbortError') setMusicStatus(err.message);}
    finally {if (!signal?.aborted) setMusicLoading(false);}
  }

  async function loadLowerVideos(signal) {
    setLibraryLoading(true);
    try {
      const response = await fetch('/api/lower-videos', {signal});
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Unable to load lower videos.');
      setLowerCategories(data.categories);
      const count = data.categories.reduce((total, category) => total + category.videos.length, 0);
      setLibraryStatus(count ? (data.warnings?.length ? `${data.warnings.length} unreadable video(s) skipped.` : '') : 'No videos found in docs/vids.');
      setLowerVideoId(previous => previous === 'random' || data.categories.some(category => category.videos.some(video => video.id === previous)) ? previous : 'random');
    } catch (err) {if (err.name !== 'AbortError') setLibraryStatus(err.message);}
    finally {if (!signal?.aborted) setLibraryLoading(false);}
  }

  async function downloadClip(clip) {
    if (titleBusy || (aiTitles && approved.has(clip?.id) && !titles[clip.id])) return;
    if (!result || !clip || needsEndingCheck(clip) || result.status === 'demo' || loading || downloadController.current) return;
    setSelected(clip);
    const selection = {videoId: result.video.id, startSeconds: clip.startSeconds, endSeconds: clip.endSeconds};
    const range = `${formatClipTime(selection.startSeconds)}–${formatClipTime(selection.endSeconds)}`;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownload({busy: true, message: `Preparing ${range}${subtitles ? ' with local white subtitles' : ' as MP4'}${tapeSlowdown ? ' and tape slowdown' : ''}${shorts ? ' in Shorts 9:16' : ''}${backgroundMusic ? ' with random background music' : ''}…`, error: false});
    try {
      const blob = await fetchClipBlob(selection.videoId, clip, controller.signal, {recovery: true, subtitles, tapeSlowdown, shorts, lowerVideo, lowerVideoId, backgroundMusic, intro, ...(aiTitles && titles[clip.id] ? {title: titles[clip.id]} : {})});
      saveDownload(blob, `test-clip-${selection.videoId}-${selection.startSeconds}-${selection.endSeconds}${subtitles ? '-subtitled' : ''}${tapeSlowdown ? '-tape' : ''}${shorts ? '-shorts' : ''}${lowerVideo ? '-lower' : ''}${backgroundMusic ? '-music' : ''}${intro ? '-intro' : ''}.mp4`);
      setDownload({busy: false, message: `${range} is ready. Check your browser downloads.`, error: false});
    } catch (err) {
      const cancelled = err.name === 'AbortError';
      setDownload({busy: false, message: cancelled ? 'Download cancelled.' : err.message, error: !cancelled, downloadUrl: err.downloadUrl});
    } finally {
      downloadController.current = null;
    }
  }

  async function downloadApproved() {
    if (titleBusy || (aiTitles && [...approved].some(id => !titles[id]))) return;
    if (!result || !approved.size || result.status === 'demo' || loading || downloadController.current) return;
    const controller = new AbortController();
    downloadController.current = controller;
    const batchApprovals = new Set(approved);
    const count = getReviewClips(result).filter(clip => batchApprovals.has(clip.id)).length;
    setDownload({busy: true, mode: 'batch', message: `Preparing ${count} approved clips…`, error: false});
    try {
      const archive = await prepareApprovedDownload({result, approved: batchApprovals, signal: controller.signal, fetchClip: (videoId, clip, signal, options) => fetchClipBlob(videoId, clip, signal, {...options, recovery: true}), subtitles, tapeSlowdown, shorts, lowerVideo, lowerVideoId, backgroundMusic, intro, titles: aiTitles ? titles : {},
        onProgress: ({index, total, clip, packing}) => setDownload({busy: true, mode: 'batch', error: false,
          message: packing ? 'Packing approved clips into a ZIP…' : `Preparing clip ${index} of ${total}: ${formatClipTime(clip.startSeconds)}–${formatClipTime(clip.endSeconds)}${subtitles ? ' with local subtitles' : ''}${tapeSlowdown ? ' and tape slowdown' : ''}${shorts ? ' in Shorts 9:16' : ''}${backgroundMusic ? ' with random background music' : ''}…`,
        }),
      });
      saveDownload(archive, `approved-clips-${result.video.id}${subtitles ? '-subtitled' : ''}${tapeSlowdown ? '-tape' : ''}${shorts ? '-shorts' : ''}${lowerVideo ? '-lower' : ''}${backgroundMusic ? '-music' : ''}${intro ? '-intro' : ''}.zip`);
      setDownload({busy: false, message: `${count} approved clips are ready in one ZIP. Check your browser downloads.`, error: false});
    } catch (err) {
      const cancelled = err.name === 'AbortError';
      setDownload({busy: false, message: cancelled ? 'Batch download cancelled.' : `Batch download stopped: ${err.message}`, error: !cancelled, downloadUrl: err.downloadUrl});
    } finally {
      downloadController.current = null;
    }
  }

  async function request(endpoint, body, smartEndingOption = smartEnding) {
    if (loading || titleBusy || downloadController.current) return;
    for (const controller of titleControllers.current.values()) controller.abort();
    titleControllers.current.clear();
    setTitleStates({});
    endingChecks.current.reset();
    commentUpdates.current.reset();
    const controller = new AbortController();
    analysisController.current = controller;
    setLoading(true);
    setError('');
    setDownload({busy: false, message: '', error: false});
    try {
      const response = await fetch(endpoint === '/api/demo' ? `${endpoint}?smartEnding=${smartEndingOption}` : endpoint, {
        method: body ? 'POST' : 'GET',
        signal: controller.signal,
        headers: body ? {'Content-Type':'application/json'} : undefined,
        body: body ? JSON.stringify({...body, smartEnding: smartEndingOption}) : undefined,
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) throw new Error(data.error || 'Unable to analyse video.');
      setResult(data);
      setSmartEnding(data.discoveryOptions?.smartEnding ?? smartEndingOption);
      setApproved(new Set());
      setSelected(getReviewClips(data)[0] || null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err.message || 'Unable to analyse video.');
      if (selected && result?.status !== 'demo') endingChecks.current.check(selected);
      if (result?.commentsStatus?.state === 'loading') commentUpdates.current.watch(result.commentsStatus.token, result.video);
    } finally {
      if (analysisController.current === controller) analysisController.current = null;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function changeSmartEnding(enabled) {
    if (!result) {setSmartEnding(enabled); return;}
    request(result.status === 'demo' ? '/api/demo' : '/api/analyse', result.status === 'demo' ? undefined : {url: result.video.url}, enabled);
  }

  async function toggleApproved(id) {
    const clip = getReviewClips(result).find(clip => clip.id === id);
    if (needsEndingCheck(clip) || titleControllers.current.has(id)) return;
    if (approved.has(id)) {setApproved(previous => {const next = new Set(previous); next.delete(id); return next;}); return;}
    if (aiTitles && result.status !== 'demo' && !titles[id]) {
      const controller = new AbortController();
      titleControllers.current.set(id, controller);
      setTitleStates(previous => ({...previous, [id]: {loading: true}}));
      const job = titleQueue.current.catch(() => {}).then(async () => {
        controller.signal.throwIfAborted();
        const response = await fetch('/api/clips/title', {method: 'POST', headers: {'Content-Type': 'application/json'}, signal: controller.signal,
          body: JSON.stringify({videoId: result.video.id, videoTitle: result.video.title.slice(0, 160), startSeconds: clip.startSeconds, endSeconds: clip.endSeconds,
            ...(clip.comment?.text ? {comment: clip.comment.text.slice(0, 1200)} : {})})});
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Unable to generate title.');
        return validateClipTitle(data.title);
      });
      titleQueue.current = job;
      try {
        const title = await job;
        if (controller.signal.aborted) return;
        setTitleStates(previous => ({...previous, [id]: {title}}));
      } catch (error) {
        if (!controller.signal.aborted) setTitleStates(previous => ({...previous, [id]: {error: `${error.message} Press Approve to retry.`}}));
        return;
      } finally {if (titleControllers.current.get(id) === controller) titleControllers.current.delete(id);}
    }
    setApproved(previous => new Set([...previous, id]));
  }

  function changeAiTitles(enabled) {
    for (const controller of titleControllers.current.values()) controller.abort();
    titleControllers.current.clear();
    setTitleStates(previous => Object.fromEntries(Object.entries(previous).filter(([, state]) => state.title)));
    setAiTitles(enabled);
    if (enabled) {setShorts(true); setApproved(new Set());}
  }

  const reviewClips = getReviewClips(result);
  const commentClips = reviewClips.filter(clip => clip.sourceKind === 'timestamp-comment');
  const clips = result?.clips || [];
  const renderClip = clip => <ClipCard key={clip.id} clip={clip} titleState={aiTitles ? titleStates[clip.id] : undefined} selected={selected?.id === clip.id} approved={approved.has(clip.id)} onPreview={setSelected} onApprove={toggleApproved} onDownload={downloadClip} approvalDisabled={loading || download.busy || Boolean(titleStates[clip.id]?.loading)} downloadDisabled={loading || download.busy || titleBusy || result.status === 'demo'}/>;
  return <div className="app-shell">
    <header className="topbar">
      <div className="topbar-inner">
        <a className="brand" href="/" aria-label="SupervisedClipGenerator home">
          <img className="brand-logo" src="/images/new-logo.png" alt="SupervisedClipGenerator" width="1640" height="664"/>
        </a>
        <div className="topbar-right"><span className="server-dot" /> Local workspace <span className="topbar-separator" /> <span className="version">v0.1 · DISCOVERY</span></div>
      </div>
    </header>

    <main className="main-container">
      {search && <KeywordSearchPage search={search}/>}
      {category && <CategoryPage key={category.id} category={category}/>}
      {!category && !search && <>
      <section className="hero">
        {initialVideo ? <div className="hero-heading"><a className="demo-link" href="#/">← Back to discovery</a><h1>Clip workspace</h1></div> : <>
        <div className="hero-heading"><h1>Analyse individual video here</h1><p>Place valid URL in box below</p></div>
        <form className="search-form" onSubmit={event => {event.preventDefault(); request('/api/analyse', {url});}}>
          <div className="search-field"><span className="link-symbol">↗</span><input autoFocus type="url" placeholder="https://www.youtube.com/watch?v=..." value={url} onChange={e => setUrl(e.target.value)} aria-label="YouTube video URL" required /></div>
          <button className="primary-button" type="submit" disabled={loading || download.busy || !url.trim()}>{loading ? <><span className="spinner"/> Analysing…</> : <>Search for clips <span aria-hidden="true">→</span></>}</button>
        </form>
        </>}
        <div className="search-bottom"><label className="export-option discovery-option" title="Target 25 seconds; use replay-interest drops to select 15–30 second endings, then check local sentence/pause boundaries. This estimates interest, not retention. Changing this rebuilds the shortlist and clears approvals."><input type="checkbox" checked={smartEnding} disabled={loading || download.busy} onChange={event => changeSmartEnding(event.target.checked)}/><span>Smart ending</span></label><span>Public YouTube videos · Local workspace · Discovery has no API fees</span>{!initialVideo && <button className="demo-link" type="button" onClick={() => request('/api/demo')} disabled={loading || download.busy}>Try offline demo ↗</button>}</div>
        {loading && <div className="analysis-progress" role="status"><progress aria-label="Analysing video"/><span>Preparing the clip shortlist and ending checks…</span></div>}
        {error && <div className="error-banner" role="alert"><b>Couldn't analyse that video.</b> {error} <span>See the README for yt-dlp setup and troubleshooting.</span>{initialVideo && <button className="demo-link" type="button" disabled={loading} onClick={() => request('/api/analyse', {url})}>Retry discovery</button>}</div>}
      </section>

      {!result && !initialVideo && <VideoDiscovery/>}

      {result && <>
        <section className="results-heading">
          <div><div className="overline">{result.status === 'demo' ? 'SYNTHETIC DEMO · NOT LIVE DATA' : 'ANALYSIS COMPLETE'}</div><h2>Clip shortlist <span className="small-number">{reviewClips.length} clips</span></h2></div>
          <div className="results-tools"><button className="outline-button" onClick={() => downloadJson(result, approved)} disabled={approved.size === 0 || loading || download.busy}>Export timestamps ({approved.size}) ↓</button><span className="export-note">{result.timings ? `${(result.timings.totalMs / 1000).toFixed(1)}s analysis · ` : ''}JSON only · Approvals are temporary</span></div>
        </section>
        <section className="video-summary"><img src={result.video.thumbnail} alt="Video thumbnail"/><div className="video-summary-body"><div className="meta-label">SOURCE VIDEO</div><h3>{result.video.title}</h3><div className="video-meta"><span>{result.video.channel}</span><span className="meta-bullet">•</span><span>{formatTime(result.video.durationSeconds)}</span><span className="meta-bullet">•</span><span>{formatCount(result.video.viewCount)} views</span></div></div><a target="_blank" rel="noopener noreferrer" href={result.video.url} className="video-open">Open video ↗</a></section>
        {result.warnings?.length > 0 && <div className="warning-area" role="status">{result.warnings.map((w,i)=><p key={i}><span>ⓘ</span> {w}</p>)}</div>}
        <div className="workspace-grid">
          <section className="moments-pane"><div className="panel-head"><h2><Symbol name="trend"/> Top replay peaks</h2><span className="count-tag">{clips.length} / 5</span></div>
            <p className="clip-list-hint">Select a card to preview and check its ending before approval.</p>
            <SponsorFilterStatus filter={result.sponsorFilter}/>
            <div className="clip-list">{clips.length ? reviewClips.filter(clip => clip.sourceKind === 'replay').map(renderClip) : <div className="no-results"><h3>{result.sources.replay !== 'unavailable' && result.sponsorFilter?.state === 'applied' ? 'No eligible replay clips' : 'Replay heatmap unavailable'}</h3><p>{result.sources.replay !== 'unavailable' && result.sponsorFilter?.state === 'applied' ? 'No replay windows remain outside the sponsor exclusions. Timestamped comments can still be reviewed separately.' : 'This video does not currently expose replay peaks to public viewers. Try a popular long-form video with a visible Most Replayed graph.'}</p></div>}
              <div className="panel-head comment-list-heading"><h2><Symbol name="quote"/> Timestamped comments</h2><span className="count-tag">{commentClips.length} / 3</span></div>
              {commentClips.length ? commentClips.map(renderClip) : <div className="no-results no-results--small" role="status">{result.commentsStatus?.state === 'loading'
                ? 'Loading timestamped comments… You can review replay clips while comments load.'
                : result.commentsStatus?.state === 'unavailable' ? result.commentsStatus.message || 'Comments could not be loaded.'
                  : 'No timestamped comments in the sampled public comments.'}
                {result.commentsStatus?.state === 'unavailable' && result.commentsStatus.token && <button type="button" className="demo-link" disabled={loading || download.busy} onClick={() => commentUpdates.current.watch(result.commentsStatus.token, result.video, true)}>Retry comments ↻</button>}
              </div>}
            </div>
            <p className="comment-disclaimer">{result.commentsStatus?.state === 'loading' ? 'Public comments are still loading in the background.' : result.commentsStatus?.state === 'unavailable'
              ? 'Comment retrieval was unavailable; this does not mean the video has no timestamped comments.'
              : <>Ranked by likes among {result.sources.sampledCommentCount} sampled comments, not all comments. Source: {result.sources.comments.replaceAll('-', ' ')}.</>}</p>
          </section>
          <aside className="right-rail"><section className="preview-pane"><div className="panel-head"><h2><Symbol name="film"/> Clip preview</h2><span className="live-label">YOUTUBE PLAYER</span></div><PreviewPane video={result.video} selected={selected}/><div className="player-footer">{selected ? <><div><strong>{formatClipTime(selected.startSeconds)} – {formatClipTime(selected.endSeconds)}</strong><p>Source segment · {Math.round(selected.endSeconds-selected.startSeconds)} sec · YouTube preview rounds to seconds</p></div><a href={`https://www.youtube.com/watch?v=${result.video.id}&t=${Math.floor(selected.startSeconds)}s`} target="_blank" rel="noopener noreferrer">Watch on YouTube ↗</a></> : <p>Choose a moment on the left.</p>}</div>{!result.video.embeddable && <p className="embed-alert">The creator may have disabled embedding. Use “Watch on YouTube” instead.</p>}
            <div className="test-download">
              <div className="export-options" role="group" aria-label="Export options">
                <label className="export-option" title="Burn local white subtitles into individual and batch downloads"><input type="checkbox" checked={subtitles} disabled={download.busy} onChange={event => setSubtitles(event.target.checked)}/><span>White subtitles</span></label>
                <label className="export-option" title="Keep the first 50% at normal speed and pitch, then gradually slow video and audio to 60% speed with a matching pitch drop"><input type="checkbox" checked={tapeSlowdown} disabled={download.busy} onChange={event => setTapeSlowdown(event.target.checked)}/><span>Tape slowdown</span></label>
                <label className="export-option" title="Zoom and centre-crop the main picture on a 720 × 1280 portrait canvas with a blurred background"><input type="checkbox" checked={shorts} disabled={download.busy || lowerVideo || aiTitles} onChange={event => setShorts(event.target.checked)}/><span>Shorts 9:16</span></label>
              </div>
              <div className="lower-video-options" role="group" aria-label="Lower video options">
                <label className="export-option" title="Add muted footage below the main video; automatically enables Shorts 9:16"><input type="checkbox" checked={lowerVideo} disabled={download.busy} onChange={event => {setLowerVideo(event.target.checked); if (event.target.checked) setShorts(true);}}/><span>Lower video</span></label>
                <select aria-label="Lower video" value={lowerVideoId} disabled={download.busy || libraryLoading} onChange={event => {setLowerVideoId(event.target.value); setLowerVideo(true); setShorts(true);}}>
                  <option value="random">Random (all videos)</option>
                  {lowerCategories.map(category => <optgroup key={category.id} label={category.label}>
                    {category.videos.length ? category.videos.map(video => <option key={video.id} value={video.id}>{video.label}</option>) : <option disabled>{libraryLoading ? 'Loading…' : 'No videos yet'}</option>}
                  </optgroup>)}
                </select>
                <button type="button" className="lower-video-refresh" title="Rescan video folders" aria-label="Refresh lower videos" disabled={download.busy || libraryLoading} onClick={() => loadLowerVideos()}>↻</button>
                {libraryStatus && <p className="lower-video-status" role="status">{libraryStatus}</p>}
              </div>
              <label className="export-option" title="Generate a short title on approval from comment text or the local clip transcript; requires OPENAI_API_KEY and Shorts layout"><input type="checkbox" checked={aiTitles} disabled={download.busy} onChange={event => changeAiTitles(event.target.checked)}/><span>AI titles · on approval · Shorts</span></label>
              <p className="ai-budget-note">GPT-5.4 · Titles: aim ≤{AI_LIMITS.titleTargetTokens}, max {AI_LIMITS.titleTokens} tokens including input/output. App-wide: {AI_LIMITS.dailyTokens.toLocaleString('en-GB')} tokens/day, resets 00:00 UTC. Includes future AI tasks using the shared client.</p>
              <div className="music-options" role="group" aria-label="Background music options">
                <label className="export-option" title="Play a randomly chosen MP3 from its 12-second mark beneath the original audio for each downloaded clip; the YouTube preview is unchanged"><input type="checkbox" checked={backgroundMusic} disabled={download.busy || musicLoading} onChange={event => setBackgroundMusic(event.target.checked)}/><span>Random background music</span></label>
                <button type="button" className="lower-video-refresh" title="Rescan music folder" aria-label="Refresh background music" disabled={download.busy || musicLoading} onClick={() => loadBackgroundMusic()}>↻</button>
                <p className="music-status" role="status">{musicLoading ? 'Loading music…' : musicStatus}</p>
              </div>
              <label className="export-option" title="Cycle intro audios from docs/intro and show the centred logo with short fades while the clip continues underneath"><input type="checkbox" checked={intro} disabled={download.busy} onChange={event => setIntro(event.target.checked)}/><span>Intro · random audio + logo</span></label>
              <p className="ai-budget-note">docs/intro · Logo lasts for the intro audio · Clip keeps playing underneath.</p>
              <div className="batch-download-actions"><button type="button" className="primary-button" onClick={downloadApproved} disabled={!approved.size || loading || download.busy || titleBusy || (aiTitles && [...approved].some(id => !titles[id])) || result.status === 'demo'}>{download.busy && download.mode === 'batch' ? <><span className="spinner"/> Preparing batch…</> : <>Batch download (ZIP) · {approved.size} approved ↓</>}</button><p>Current action: download all approved clips as one ZIP.</p></div>
              <YouTubeUploadPanel key={result.video.id}
                clips={getReviewClips(result).filter(clip => approved.has(clip.id) && !needsEndingCheck(clip)).map(clip => ({
                  videoId: result.video.id, startSeconds: clip.startSeconds, endSeconds: clip.endSeconds, title: titles[clip.id],
                }))}
                effects={{subtitles, tapeSlowdown, shorts, lowerVideo, lowerVideoId, backgroundMusic, intro}}
                disabled={loading || download.busy || titleBusy || result.status === 'demo'}/>
              {download.busy && <button type="button" className="demo-link download-cancel" onClick={() => downloadController.current?.abort()}>Cancel download</button>}
              {download.downloadUrl && <a className="outline-button direct-download-button" href={download.downloadUrl} download>Download prepared MP4 directly ↓</a>}
              {download.message && <p className={download.error ? 'download-message download-message--error' : 'download-message'} role={download.error ? 'alert' : 'status'}>{download.message}</p>}
            </div>
          </section></aside>
        </div>
      </>}
      </>}
    </main>
    <footer className="footer"><span>CLIPFOUNDRY <span>·</span> LOCAL-FIRST CREATOR TOOLS</span><span>Local subtitles & clips · Optional AI titles</span></footer>
  </div>;
}
