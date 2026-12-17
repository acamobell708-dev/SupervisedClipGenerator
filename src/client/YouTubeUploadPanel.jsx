import React, { useEffect, useRef, useState } from 'react';

async function request(path, options = {}) {
  const response = await fetch(path, {cache: 'no-store', ...options});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Unable to reach the YouTube upload service. Try again.');
    error.status = response.status;
    throw error;
  }
  return data;
}

const labels = {pending: 'Waiting', preparing: 'Rendering', retrying: 'Retrying source download…', uploading: 'Uploading', uploaded: 'Uploaded', failed: 'Failed', review: 'Check in Studio'};

export function YouTubeUploadPanel({clips, effects, disabled}) {
  const [open, setOpen] = useState(false);
  const [connection, setConnection] = useState(null);
  const [job, setJob] = useState(null);
  const [description, setDescription] = useState('');
  const [visibility, setVisibility] = useState('unlisted');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const connectionVersion = useRef(0);
  const channel = connection?.channel;
  const running = job?.state === 'running';
  const ready = clips.length > 0 && clips.every(clip => clip.title);
  const descriptionValid = new TextEncoder().encode(description).length <= 5000 && !/[<>\u0000]/.test(description);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    async function load() {
      const version = ++connectionVersion.current;
      const current = () => !controller.signal.aborted && version === connectionVersion.current;
      try {
        const auth = await request('/api/youtube/connection', {signal: controller.signal});
        if (!current()) return;
        setConnection(auth);
        setError('');
        if (!auth.channel) setJob(null);
        if (!auth.channel || submittingRef.current) return;
        const data = await request('/api/youtube/uploads', {signal: controller.signal});
        if (current() && !submittingRef.current) setJob(data.job);
      } catch (err) {
        if (current()) setError(err.message);
      }
    }
    void load();
    window.addEventListener('focus', load);
    return () => {controller.abort(); window.removeEventListener('focus', load);};
  }, [open]);

  const jobId = job?.id;
  useEffect(() => {
    if (!open || !running) return;
    const controller = new AbortController();
    let timer;
    function schedule() {timer = setTimeout(poll, 2500);}
    async function poll() {
      try {
        const {job: latest} = await request('/api/youtube/uploads?id=' + encodeURIComponent(jobId), {signal: controller.signal});
        if (controller.signal.aborted) return;
        setJob(latest);
        setError('');
        if (latest?.state === 'running') schedule();
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err.message);
        if (err.status === 401) {
          setConnection(previous => ({...previous, channel: null}));
          setJob(null);
          return;
        }
        schedule();
      }
    }
    schedule();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [open, running, jobId]);

  async function submit(retry = false) {
    if (submittingRef.current || !channel || disabled || running || (!retry && (!ready || !descriptionValid))) return;
    connectionVersion.current++;
    submittingRef.current = true;
    setSubmitting(true);
    setError('');
    try {
      const url = retry ? '/api/youtube/uploads/' + job.id + '/retry' : '/api/youtube/uploads';
      const body = {channelId: channel.id, description, visibility, clips: clips.map(clip => ({...effects, ...clip}))};
      const data = await request(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: retry ? undefined : JSON.stringify(body)});
      setJob(data.job);
    } catch (err) {setError(err.message);}
    finally {submittingRef.current = false; setSubmitting(false);}
  }

  async function disconnect() {
    connectionVersion.current++;
    setError('');
    try {
      await request('/api/youtube/disconnect', {method: 'POST'});
      setConnection(previous => ({...previous, channel: null}));
      setJob(null);
    } catch (err) {setError(err.message);}
  }

  const wrongOrigin = connection?.origin && connection.origin !== window.location.origin;
  const sameChannelJob = job && job.channelId === channel?.id;
  return <div className="youtube-upload">
    <button className="outline-button" type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>Upload approved clips to YouTube</button>
    {open && <div className="youtube-upload-panel">
      {!connection && !error && <p role="status">Checking YouTube connection…</p>}
      {connection && !connection.configured && <p>Set up Google OAuth in .env and restart the app to connect your channel.</p>}
      {wrongOrigin && <p>Open the app at <a href={connection.origin}>{connection.origin}</a> to connect YouTube.</p>}
      {connection?.configured && !wrongOrigin && !channel && <p><a className="outline-button" href="/auth/google/start" target="_blank" rel="noopener noreferrer">Connect YouTube ↗</a> Return here after authorising your channel.</p>}
      {channel && !wrongOrigin && <>
        <div className="youtube-channel"><strong>{channel.title}</strong><button type="button" className="demo-link" onClick={disconnect} disabled={running || submitting}>Disconnect</button></div>
        {sameChannelJob && <div className="youtube-job" aria-live="polite">
          <strong>Batch {job.state} · {job.visibility}</strong>
          <ul>{job.clips.map((clip, index) => <li key={index}>
            {clip.video ? <a href={clip.video.visibility === 'private' || clip.state === 'review'
              ? 'https://studio.youtube.com/video/' + clip.video.id + '/edit' : 'https://www.youtube.com/watch?v=' + clip.video.id}
              target="_blank" rel="noopener noreferrer">{clip.title} ↗</a> : clip.title}
            {' · '}{labels[clip.state] || clip.state}{clip.error && <p className="download-message--error">{clip.error}</p>}
          </li>)}</ul>
          {['failed', 'interrupted'].includes(job.state) && <button type="button" className="outline-button" disabled={disabled || submitting} onClick={() => submit(true)}>Retry remaining clips</button>}
        </div>}
        {!running && <>
          {clips.length > 0 ? <ol>{clips.map((clip, index) => <li key={index}>{clip.title || 'Generated title needed'}</li>)}</ol> : <p>Approve a clip to start an upload.</p>}
          {clips.length > 0 && !ready && <p>Enable AI titles and approve each clip to generate its upload title.</p>}
          {ready && <form onSubmit={event => {event.preventDefault(); void submit();}}>
            <label>Visibility<select value={visibility} onChange={event => setVisibility(event.target.value)}>
              <option value="unlisted">Unlisted</option><option value="private">Private</option><option value="public">Public</option>
            </select></label>
            {visibility === 'unlisted' && <p>Anyone with the link can watch.</p>}
            <label>YouTube description for all clips<textarea value={description} onChange={event => setDescription(event.target.value)} maxLength={5000} rows={2}/></label>
            {!descriptionValid && <p className="download-message--error">Use up to 5,000 bytes and omit angle brackets.</p>}
            <button className="primary-button" type="submit" disabled={disabled || submitting || !descriptionValid}>
              {submitting ? 'Starting upload…' : 'Upload ' + clips.length + (clips.length === 1 ? ' clip' : ' clips') + ' as ' + visibility}
            </button>
          </form>}
        </>}
      </>}
      {error && <p className="download-message download-message--error" role="alert">{error}</p>}
    </div>}
  </div>;
}
