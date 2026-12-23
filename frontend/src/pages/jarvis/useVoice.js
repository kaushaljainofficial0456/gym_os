/**
 * VOICE -- tap to talk on the Jarvis page.
 *
 * Listening: the browser's own speech recognition by default (free, no
 * key). If the operator configured a server speech endpoint
 * (JARVIS_STT_URL), the clip is recorded locally and sent once to
 * /api/jarvis/stt instead. One tap = one utterance; nothing listens in
 * the background and nothing is recorded before the tap.
 *
 * Hands-free is Jarvis mode (wake.js), switched on by the owner: while
 * it's on, the mic button wakes it instead of starting a second
 * recogniser (a page gets one at a time).
 *
 * Speaking is speech.js: one speaker for the whole app, the server's
 * premium voice when there is one, else the most natural browser voice.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../../api.js';
import * as speech from './speech.js';
import { wakeStore, summon } from './wake.js';
import { browserRecogniser, isBrave, isIOS, noSpeechMessage, blockedMessage } from './hearing.js';

const SR = browserRecogniser();
// An iPhone goes on listening until it is told to stop.
const IOS_QUIET_MS = 1_500;
const IOS_NOTHING_MS = 8_000;
const MAX_CLIP_MS = 15_000;
const SILENCE_MS = 1_400;
const NO_SPEECH_MS = 7_000;

/** Where spoken audio goes, said plainly for the settings sheet. */
export function audioRoute(serverStt) {
  if (serverStt) return 'Your voice is recorded on this device after you tap, and sent once to this gym\'s own speech server to be turned into text.';
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Edg\//.test(ua)) return "Microsoft Edge turns your speech into text using Microsoft's online speech service, after you tap.";
  if (/Chrome\//.test(ua) && !/OPR\//.test(ua)) return "Chrome turns your speech into text using Google's online speech service, after you tap.";
  if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return 'Safari turns your speech into text with Apple\'s speech recognition (on the device where it can), after you tap.';
  return "Your browser's own speech service turns your speech into text after you tap; it may use its maker's online service.";
}

export function voiceSupport() {
  if (typeof window === 'undefined') return { stt: false, tts: false, record: false };
  return {
    stt: !!SR && !isBrave(),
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
  'no-speech': "I didn't hear anything. Tap and speak, or type.",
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

export default function useVoice({ serverStt = false, onFinal, lang = 'en-IN' } = {}) {
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState(null);
  const [level, setLevel] = useState(0);
  const [permission, setPermission] = useState('unknown'); // granted | denied | prompt | unknown
  const sp = useSyncExternalStore(speech.speechStore.subscribe, speech.speechStore.get);
  const mode = useSyncExternalStore(wakeStore.subscribe, wakeStore.get);
  const recRef = useRef(null);
  const mediaRef = useRef(null);
  const cancelledRef = useRef(false);
  const autoRef = useRef(false);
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

  /* ── listening: the browser's recogniser ── */
  const listenBrowser = useCallback(() => {
    const rec = new SR();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 4;
    let finalText = '';
    let unfinished = ''; // some phones end without ever calling it final
    let altTexts = [];
    let quiet = 0;
    const endAfter = (ms) => {
      if (!isIOS()) return;
      clearTimeout(quiet);
      quiet = setTimeout(() => { try { rec.stop(); } catch { /* */ } quiet = setTimeout(() => { if (recRef.current === rec) rec.onend(); }, 1500); }, ms);
    };
    endAfter(IOS_NOTHING_MS);
    rec.onresult = (e) => {
      endAfter(IOS_QUIET_MS);
      let now = '';
      for (let i = e.resultIndex; i < e.results.length; i += 1) {
        const r = e.results[i];
        if (r.isFinal) {
          finalText += `${r[0].transcript} `;
          // the recogniser's other guesses, kept for the server to choose from
          const others = [];
          for (let k = 1; k < Math.min(r.length || 1, 4); k += 1) others.push(r[k].transcript);
          altTexts = others.length ? others.map((o) => `${finalText.slice(0, finalText.length - r[0].transcript.length - 1)}${o}`.trim()) : altTexts;
        } else now += r[0].transcript;
      }
      unfinished = now;
      setInterim(`${finalText}${now}`.trim());
      setLevel(0.55 + Math.random() * 0.35);
    };
    rec.onspeechstart = () => setLevel(0.7);
    rec.onspeechend = () => setLevel(0.15);
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      if (e.error === 'not-allowed') setPermission('denied');
      setError(e.error === 'not-allowed' ? blockedMessage('Then try again, or type.') : e.error === 'service-not-allowed' ? noSpeechMessage() : MIC_ERRORS[e.error] || 'Voice input stopped. Type instead, or try again.');
    };
    rec.onend = () => {
      clearTimeout(quiet);
      if (recRef.current !== rec) return;
      recRef.current = null;
      setListening(false);
      setLevel(0);
      setInterim('');
      const text = `${finalText}${unfinished}`.trim();
      if (text && !cancelledRef.current) onFinalRef.current?.(text, 'voice', altTexts);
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
      if (e?.name === 'NotAllowedError') { setPermission('denied'); setError(blockedMessage('Then try again, or type.')); } else setError(MIC_ERRORS['audio-capture']);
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
    // Voice activity: the first ~300 ms measure the room, and speech is
    // anything well above that floor -- a fan or a busy gym floor raises
    // the bar instead of keeping the clip open forever.
    let floor = 0;
    let floorN = 0;
    const started = Date.now();
    const tick = () => {
      if (analyser) {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) { const v = (buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.min(1, Math.sqrt(sum / buf.length) * 4);
        if (Date.now() - started < 300) { floor = (floor * floorN + rms) / (floorN + 1); floorN += 1; }
        const bar = Math.min(0.5, Math.max(0.1, floor * 2.5));
        // Re-render only when the level visibly changes, not every frame.
        if (Math.abs(rms - shown) > 0.06) { shown = rms; setLevel(rms); }
        if (rms > bar) { heard = true; quietSince = 0; } else if (heard) quietSince ||= Date.now();
        if (heard && quietSince && Date.now() - quietSince > SILENCE_MS) { stop(); return; }
        if (!heard && Date.now() - started > NO_SPEECH_MS) { cancelledRef.current = true; stop(); if (!autoRef.current) setError(MIC_ERRORS['no-speech']); return; }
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
    // Jarvis mode already has the microphone: wake it instead.
    if (wakeStore.get().on) { summon(); return; }
    autoRef.current = false;
    setError(null);
    if (micBlockedByPolicy()) { setError('The microphone is switched off for this site. Type instead.'); return; }
    if (!canListen) { setError(noSpeechMessage()); return; }
    speech.unlockAudio();
    speech.stopSpeaking();
    cancelledRef.current = false;
    setInterim('');
    setListening(true);
    if (serverStt) listenServer(); else listenBrowser();
  }, [canListen, listenBrowser, listenServer, serverStt]);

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
  }, []);

  return {
    canListen, canSpeak: support.tts || sp.engine !== 'browser', listening, transcribing, interim, error, clearError: () => setError(null),
    level, speaking: sp.speaking, muted: sp.muted, setMuted: speech.setMuted, speak: speech.speak, stopSpeaking: speech.stopSpeaking,
    start, stop, cancel, permission, mode,
    voices: sp.voices, voiceURI: sp.voiceURI, setVoiceURI: speech.setVoiceURI, rate: sp.rate, setRate: speech.setRate,
    engine: sp.engine, serverVoices: sp.serverVoices, serverVoice: sp.serverVoice, setServerVoice: speech.setServerVoice, using: sp.using,
    provider: serverStt ? 'server' : 'browser',
  };
}
