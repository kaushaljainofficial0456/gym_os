/**
 * VOICE -- push to talk, never always on.
 *
 * Listening: the browser's own speech recognition by default (free, no
 * key). If the operator configured a server speech endpoint
 * (JARVIS_STT_URL), the clip is recorded locally and sent once to
 * /api/jarvis/stt instead. One tap = one utterance; nothing listens in
 * the background and nothing is recorded before the tap.
 *
 * Speaking: the browser's own voice (or the operator's JARVIS_TTS_URL).
 * Stock voices only -- no cloned or character voices. Muting is
 * remembered on this device.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
const MUTE_KEY = 'jarvis-muted';
const MAX_CLIP_MS = 15_000;
const SILENCE_MS = 1_600;

export function voiceSupport() {
  if (typeof window === 'undefined') return { stt: false, tts: false, record: false };
  return {
    stt: !!SR,
    tts: 'speechSynthesis' in window,
    record: !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder !== 'undefined',
  };
}

/** Is the microphone switched off for this page by the site's own policy? */
function micBlockedByPolicy() {
  try {
    const policy = document.permissionsPolicy || document.featurePolicy;
    return policy?.allowsFeature ? policy.allowsFeature('microphone') === false : false;
  } catch { return false; }
}

const MIC_ERRORS = {
  'not-allowed': 'Microphone access is blocked. Allow the microphone for this site in your browser settings, or type instead.',
  'service-not-allowed': "This browser won't run speech recognition here. Type instead.",
  'no-speech': "I didn't hear anything. Tap the orb and speak, or type.",
  'audio-capture': 'No microphone was found. Type instead.',
  network: "The browser's speech service couldn't be reached. Type instead, or try again.",
  'language-not-supported': "This browser can't recognise English (India) speech. Type instead.",
};

const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

export default function useVoice({ serverStt = false, serverTts = false, onFinal, lang = 'en-IN' } = {}) {
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState(null);
  const [speaking, setSpeaking] = useState(false);
  const [level, setLevel] = useState(0);
  const [muted, setMutedState] = useState(() => { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } });
  const [permission, setPermission] = useState('unknown'); // granted | denied | prompt | unknown
  const recRef = useRef(null);
  const mediaRef = useRef(null);
  const cancelledRef = useRef(false);
  const audioRef = useRef(null);
  const onFinalRef = useRef(onFinal);
  useEffect(() => { onFinalRef.current = onFinal; });

  const support = voiceSupport();
  const canListen = serverStt ? support.record : support.stt;

  useEffect(() => {
    let status = null;
    let alive = true;
    navigator.permissions?.query({ name: 'microphone' }).then((s) => {
      if (!alive) return;
      status = s;
      setPermission(s.state);
      s.onchange = () => setPermission(s.state);
    }).catch(() => { /* Firefox and Safari may not answer: stay "unknown" */ });
    return () => { alive = false; if (status) status.onchange = null; };
  }, []);

  /* ── speaking ── */
  const stopSpeaking = useCallback(() => {
    try { window.speechSynthesis?.cancel(); } catch { /* */ }
    if (audioRef.current) { audioRef.current.pause(); URL.revokeObjectURL(audioRef.current.src); audioRef.current = null; }
    setSpeaking(false);
  }, []);

  const speakBrowser = useCallback((text) => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const voices = synth.getVoices();
    const voice = voices.find((v) => v.lang === lang) || voices.find((v) => v.lang?.startsWith('en-GB')) || voices.find((v) => v.lang?.startsWith('en'));
    // Short utterances: some browsers cut a long one off mid-sentence.
    const parts = String(text).match(/[^.!?\n]+[.!?]?/g)?.map((x) => x.trim()).filter(Boolean) || [text];
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = lang;
      if (voice) u.voice = voice;
      u.rate = 1.03;
      if (i === 0) u.onstart = () => setSpeaking(true);
      if (i === parts.length - 1) { u.onend = () => setSpeaking(false); u.onerror = () => setSpeaking(false); }
      synth.speak(u);
    });
  }, [lang]);

  const speak = useCallback(async (text) => {
    if (muted || !text) return;
    stopSpeaking();
    if (serverTts) {
      try {
        const res = await fetch('/api/jarvis/tts', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: String(text).slice(0, 900) }),
        });
        if (res.ok) {
          const url = URL.createObjectURL(await res.blob());
          const audio = new Audio(url);
          audioRef.current = audio;
          audio.onplay = () => setSpeaking(true);
          audio.onended = () => { setSpeaking(false); URL.revokeObjectURL(url); if (audioRef.current === audio) audioRef.current = null; };
          await audio.play();
          return;
        }
      } catch { /* fall through to the browser's voice */ }
    }
    speakBrowser(text);
  }, [muted, serverTts, speakBrowser, stopSpeaking]);

  const setMuted = useCallback((m) => {
    setMutedState(m);
    try { localStorage.setItem(MUTE_KEY, m ? '1' : '0'); } catch { /* */ }
    if (m) stopSpeaking();
  }, [stopSpeaking]);

  /* ── listening: the browser's recogniser ── */
  const listenBrowser = useCallback(() => {
    const rec = new SR();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = '';
    rec.onresult = (e) => {
      let now = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const r = e.results[i];
        if (r.isFinal) finalText += `${r[0].transcript} `; else now += r[0].transcript;
      }
      setInterim(`${finalText}${now}`.trim());
      setLevel(0.55 + Math.random() * 0.35);
    };
    rec.onspeechstart = () => setLevel(0.7);
    rec.onspeechend = () => setLevel(0.15);
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      if (e.error === 'not-allowed') setPermission('denied');
      setError(MIC_ERRORS[e.error] || 'Voice input stopped. Type instead, or try again.');
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      setLevel(0);
      setInterim('');
      const text = finalText.trim();
      if (text && !cancelledRef.current) onFinalRef.current?.(text, 'voice');
    };
    recRef.current = rec;
    try { rec.start(); } catch { recRef.current = null; setListening(false); setError('Voice input could not start. Type instead.'); }
  }, [lang]);

  /* ── listening: record a clip for the server's recogniser ── */
  const listenServer = useCallback(async () => {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      setListening(false);
      if (e?.name === 'NotAllowedError') { setPermission('denied'); setError(MIC_ERRORS['not-allowed']); } else setError(MIC_ERRORS['audio-capture']);
      return;
    }
    setPermission('granted');
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => window.MediaRecorder.isTypeSupported?.(m)) || '';
    const recorder = new window.MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    const AC = window.AudioContext || window.webkitAudioContext;
    const ac = AC ? new AC() : null;
    const analyser = ac ? ac.createAnalyser() : null;
    if (ac && analyser) { ac.createMediaStreamSource(stream).connect(analyser); analyser.fftSize = 512; }
    const buf = analyser ? new Uint8Array(analyser.fftSize) : null;
    let heard = false;
    let quietSince = 0;
    let raf = 0;
    let shown = 0;
    const started = Date.now();
    const tick = () => {
      if (analyser) {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.min(1, Math.sqrt(sum / buf.length) * 4);
        // Re-render only when the level visibly changes, not every frame.
        if (Math.abs(rms - shown) > 0.06) { shown = rms; setLevel(rms); }
        if (rms > 0.12) { heard = true; quietSince = 0; } else if (heard) quietSince ||= Date.now();
        if (heard && quietSince && Date.now() - quietSince > SILENCE_MS) { stop(); return; }
      }
      if (Date.now() - started > MAX_CLIP_MS) { stop(); return; }
      raf = requestAnimationFrame(tick);
    };
    const cleanup = () => {
      cancelAnimationFrame(raf);
      stream.getTracks().forEach((t) => t.stop());
      ac?.close().catch(() => {});
      mediaRef.current = null;
      setLevel(0);
    };
    function stop() { if (recorder.state !== 'inactive') recorder.stop(); }
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      cleanup();
      setListening(false);
      if (cancelledRef.current || !chunks.length) return;
      setTranscribing(true);
      try {
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        const audio = await blobToBase64(blob);
        const out = await api('/jarvis/stt', { method: 'POST', body: JSON.stringify({ audio, mime: blob.type }) });
        if (out.text) onFinalRef.current?.(out.text, 'voice');
        else setError("I didn't catch that. Try again, or type.");
      } catch (e) {
        setError(e.message || 'Speech could not be turned into text. Type instead.');
      } finally { setTranscribing(false); }
    };
    mediaRef.current = { recorder, stop };
    recorder.start();
    raf = requestAnimationFrame(tick);
  }, []);

  const start = useCallback(() => {
    if (recRef.current || mediaRef.current) return;
    setError(null);
    if (micBlockedByPolicy()) { setError('The microphone is switched off for this site. Type instead.'); return; }
    if (!canListen) { setError("This browser can't take voice input. Type instead -- Chrome, Edge and Safari can."); return; }
    stopSpeaking();
    cancelledRef.current = false;
    setInterim('');
    setListening(true);
    if (serverStt) listenServer(); else listenBrowser();
  }, [canListen, listenBrowser, listenServer, serverStt, stopSpeaking]);

  /** Finish the utterance and send what was heard. */
  const stop = useCallback(() => {
    if (recRef.current) { try { recRef.current.stop(); } catch { /* */ } }
    if (mediaRef.current) mediaRef.current.stop();
  }, []);

  /** Drop the utterance: nothing is sent. */
  const cancel = useCallback(() => {
    cancelledRef.current = true;
    if (recRef.current) { try { recRef.current.abort(); } catch { /* */ } }
    if (mediaRef.current) mediaRef.current.stop();
    setListening(false);
    setInterim('');
  }, []);

  useEffect(() => () => {
    cancelledRef.current = true;
    try { recRef.current?.abort(); } catch { /* */ }
    mediaRef.current?.stop();
    try { window.speechSynthesis?.cancel(); } catch { /* */ }
    if (audioRef.current) audioRef.current.pause();
  }, []);

  return {
    canListen, canSpeak: support.tts || serverTts, listening, transcribing, interim, error, clearError: () => setError(null),
    level, speaking, muted, setMuted, speak, stopSpeaking, start, stop, cancel, permission,
  };
}
