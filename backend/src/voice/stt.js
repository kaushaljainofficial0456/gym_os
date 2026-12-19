// ============================================================
// SARVAM SAARAS -- real-time speech-to-text for one call.
//
// wss://api.sarvam.ai/speech-to-text-realtime/ws, header
// api-subscription-key; query: language_code, model (saaras:v3-realtime),
// encoding=mulaw, sample_rate=8000, endpointing=vad, stream_type,
// silence_duration_ms. Client sends {"event":"audio_input","audio":<b64>};
// the server sends vad.speech_start / vad.speech_end, transcript.partial /
// transcript.final {text}, session.end {audio_duration_s}, error.
// (docs.sarvam.ai, realtime streaming, read 15 November 2026)
//
// Plivo's μ-law frames are forwarded as they arrive (already base64).
// If the socket drops mid-call it is reopened (twice at most) and the last
// two seconds of audio are replayed so the member's words are not lost.
// ============================================================
import WebSocket from 'ws';

const REPLAY_FRAMES = 100;        // 2 s of 20 ms frames
const MAX_RECONNECTS = 2;

export function sttUrl(base, { language, model, streamType, silenceMs }) {
  const q = new URLSearchParams({
    language_code: language, model, encoding: 'mulaw', sample_rate: '8000', endpointing: 'vad',
    stream_type: streamType, silence_duration_ms: String(silenceMs), mode: 'transcribe',
  });
  return `${base}?${q}`;
}

/**
 * Open the transcription stream. `onEvent({ type, text?, final? })` gets
 * speech_start, speech_end, partial, final and error ({ fatal }).
 * Returns { send(b64), close(), sentSecs(), billedSecs(), ready }.
 */
export function openStt({ key, url, language = 'en-IN', model = 'saaras:v3-realtime', streamType = 'fast', silenceMs = 500, onEvent = () => {}, log = () => {} }) {
  let ws = null;
  let closed = false;
  let reconnects = 0;
  let frames = 0;
  let billed = null;
  const recent = [];
  let openResolve;
  const ready = new Promise((r) => { openResolve = r; });

  const connect = () => {
    ws = new WebSocket(sttUrl(url, { language, model, streamType, silenceMs }), { headers: { 'api-subscription-key': key }, handshakeTimeout: 5000 });
    ws.on('open', () => {
      openResolve(true);
      if (reconnects > 0) for (const b64 of recent) ws.send(JSON.stringify({ event: 'audio_input', audio: b64 }));
    });
    ws.on('message', (data) => {
      let e;
      try { e = JSON.parse(String(data)); } catch { return; }
      const t = e.event || e.type;
      if (t === 'vad.speech_start') onEvent({ type: 'speech_start' });
      else if (t === 'vad.speech_end') onEvent({ type: 'speech_end' });
      else if (t === 'transcript.partial') onEvent({ type: 'partial', text: String(e.text || e.data?.text || '') });
      else if (t === 'transcript.final') onEvent({ type: 'final', text: String(e.text || e.data?.text || ''), language: e.language || null });
      else if (t === 'session.end') { const s = Number(e.audio_duration_s); if (Number.isFinite(s)) billed = (billed || 0) + s; }
      else if (t === 'error') onEvent({ type: 'error', fatal: !!e.is_fatal, code: e.code || null });
    });
    ws.on('error', (err) => log('stt_socket_error', { message: String(err?.message || err).slice(0, 120) }));
    ws.on('close', (code) => {
      if (closed) return;
      // 1003 = key/quota/rate limit, 4000 = bad parameters: retrying will not help.
      if (code === 1003 || code === 4000 || reconnects >= MAX_RECONNECTS) {
        openResolve(false);
        onEvent({ type: 'error', fatal: true, code });
        return;
      }
      reconnects += 1;
      log('stt_reconnect', { code, attempt: reconnects });
      setTimeout(() => { if (!closed) connect(); }, 200 * reconnects);
    });
  };
  connect();

  return {
    ready,
    send(b64) {
      frames += 1;
      recent.push(b64);
      if (recent.length > REPLAY_FRAMES) recent.shift();
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: 'audio_input', audio: b64 }));
    },
    close() {
      if (closed) return;
      closed = true;
      try { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ event: 'end' })); } catch { /* closing anyway */ }
      setTimeout(() => { try { ws?.close(); } catch { /* gone */ } }, 300);
    },
    /** Seconds of audio sent (20 ms per Plivo frame). */
    sentSecs: () => Math.round(frames * 0.02),
    /** Seconds Sarvam said it billed (session.end), when it said so. */
    billedSecs: () => (billed === null ? null : Math.round(billed)),
  };
}
