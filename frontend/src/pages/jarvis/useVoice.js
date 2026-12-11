/**
 * VOICE -- push to talk, never always on.
 *
 * Listening: the browser's own speech recognition by default (free, no
 * key). If the operator configured a server speech endpoint
 * (JARVIS_STT_URL), the clip is recorded locally and sent once to
 * /api/jarvis/stt instead. One tap = one utterance; nothing listens in
 * the background and nothing is recorded before the tap.
 *
 * Conversation mode (off unless the owner turns it on, remembered on this
 * device): after Jarvis answers something that was SPOKEN, it listens once
 * more, so a back-and-forth needs no taps. It stops the moment the owner
 * taps stop or presses Esc, when the tab is hidden, and after two turns in
 * which nobody spoke. There is no wake word and no background listening.
 *
 * Speaking: the browser's own voice (or the operator's JARVIS_TTS_URL).
 * Stock voices only -- no cloned or character voices. The voice, speed and
 * mute are remembered on this device. Tapping the mic while Jarvis talks
 * cuts it off and listens (barge-in).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';

const SR = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
const MUTE_KEY = 'jarvis-muted';
const VOICE_KEY = 'jarvis-voice';
const RATE_KEY = 'jarvis-rate';
const CONVO_KEY = 'jarvis-conversation';
const MAX_CLIP_MS = 15_000;
const SILENCE_MS = 1_400;
const NO_SPEECH_MS = 7_000;
const read = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };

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
  const [voices, setVoices] = useState([]);
  const [voiceURI, setVoiceURIState] = useState(() => read(VOICE_KEY, ''));
  const [rate, setRateState] = useState(() => Math.min(1.4, Math.max(0.7, Number(read(RATE_KEY, '1.03')) || 1.03)));
  const [conversation, setConversationState] = useState(() => read(CONVO_KEY, '0') === '1');
  const listenAfterRef = useRef(false);
  const quietTurnsRef = useRef(0);
  const startRef = useRef(null);
  const autoRef = useRef(false);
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

  /* ── the voices this browser offers (they load late in Chrome) ── */
  useEffect(() => {
    const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
    if (!synth) return undefined;
    const load = () => setVoices(synth.getVoices().filter((v) => /^en/i.test(v.lang)).map((v) => ({ uri: v.voiceURI, name: v.name, lang: v.lang, local: v.localService })));
    load();
    synth.addEventListener?.('voiceschanged', load);
    return () => synth.removeEventListener?.('voiceschanged', load);
  }, []);

  /* ── conversation mode: listen again after a spoken answer ── */
  const listenAgain = useCallback(() => {
    const go = listenAfterRef.current;
    listenAfterRef.current = false;
    if (!go || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    setTimeout(() => startRef.current?.({ auto: true }), 350);
  }, []);
  useEffect(() => {
    const off = () => { if (document.visibilityState !== 'visible') listenAfterRef.current = false; };
    document.addEventListener('visibilitychange', off);
    return () => document.removeEventListener('visibilitychange', off);
  }, []);

  /* ── speaking ── */
  const stopSpeaking = useCallback(() => {
    listenAfterRef.current = false;
    try { window.speechSynthesis?.cancel(); } catch { /* */ }
    if (audioRef.current) { audioRef.current.pause(); URL.revokeObjectURL(audioRef.current.src); audioRef.current = null; }
    setSpeaking(false);
  }, []);

  const speakBrowser = useCallback((text) => {
    const synth = window.speechSynthesis;
    if (!synth) { listenAgain(); return; }
    const all = synth.getVoices();
    const voice = all.find((v) => v.voiceURI === voiceURI) || all.find((v) => v.lang === lang) || all.find((v) => v.lang?.startsWith('en-GB')) || all.find((v) => v.lang?.startsWith('en'));
    // Short utterances: some browsers cut a long one off mid-sentence.
    const parts = String(text).match(/[^.!?\n]+[.!?]?/g)?.map((x) => x.trim()).filter(Boolean) || [text];
    parts.forEach((part, i) => {
      const u = new SpeechSynthesisUtterance(part);
      u.lang = voice?.lang || lang;
      if (voice) u.voice = voice;
      u.rate = rate;
      if (i === 0) u.onstart = () => setSpeaking(true);
      if (i === parts.length - 1) {
        u.onend = () => { setSpeaking(false); listenAgain(); };
        u.onerror = (e) => { setSpeaking(false); if (e?.error !== 'interrupted' && e?.error !== 'canceled') listenAgain(); };
      }
      synth.speak(u);
    });
  }, [lang, listenAgain, rate, voiceURI]);

  /** Say a reply. `listenAfter`: in conversation mode, listen again when it ends. */
  const speak = useCallback(async (text, { listenAfter = false } = {}) => {
    const wantListen = listenAfter && conversation;
    if (muted || !text) {
      listenAfterRef.current = wantListen;
      if (wantListen) listenAgain();
      return;
    }
    stopSpeaking();
    listenAfterRef.current = wantListen;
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
          audio.onended = () => { setSpeaking(false); URL.revokeObjectURL(url); if (audioRef.current === audio) audioRef.current = null; listenAgain(); };
          await audio.play();
          return;
        }
      } catch { /* fall through to the browser's voice */ }
    }
    speakBrowser(text);
  }, [conversation, listenAgain, muted, serverTts, speakBrowser, stopSpeaking]);

  const setMuted = useCallback((m) => {
    setMutedState(m);
    write(MUTE_KEY, m ? '1' : '0');
    if (m) stopSpeaking();
  }, [stopSpeaking]);
  const setVoiceURI = useCallback((uri) => { setVoiceURIState(uri); write(VOICE_KEY, uri); }, []);
  const setRate = useCallback((r) => { const v = Math.min(1.4, Math.max(0.7, Number(r) || 1)); setRateState(v); write(RATE_KEY, String(v)); }, []);
  const setConversation = useCallback((on) => {
    setConversationState(!!on);
    write(CONVO_KEY, on ? '1' : '0');
    if (!on) listenAfterRef.current = false;
    quietTurnsRef.current = 0;
  }, []);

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
      // A quiet turn in conversation mode just ends the conversation.
      if (e.error === 'no-speech' && autoRef.current) return;
      setError(MIC_ERRORS[e.error] || 'Voice input stopped. Type instead, or try again.');
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      setLevel(0);
      setInterim('');
      const text = finalText.trim();
      if (text && !cancelledRef.current) { quietTurnsRef.current = 0; onFinalRef.current?.(text, 'voice'); } else if (!text) quietTurnsRef.current += 1;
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
        if (!heard && Date.now() - started > NO_SPEECH_MS) { cancelledRef.current = true; quietTurnsRef.current += 1; stop(); if (!autoRef.current) setError(MIC_ERRORS['no-speech']); return; }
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

  const start = useCallback(({ auto = false } = {}) => {
    if (recRef.current || mediaRef.current) return;
    // Conversation mode stops itself after two turns in which nobody spoke.
    if (auto && quietTurnsRef.current >= 2) { quietTurnsRef.current = 0; return; }
    if (!auto) quietTurnsRef.current = 0;
    autoRef.current = auto;
    setError(null);
    if (micBlockedByPolicy()) { setError('The microphone is switched off for this site. Type instead.'); return; }
    if (!canListen) { setError("This browser can't take voice input. Type instead -- Chrome, Edge and Safari can."); return; }
    stopSpeaking();
    cancelledRef.current = false;
    setInterim('');
    setListening(true);
    if (serverStt) listenServer(); else listenBrowser();
  }, [canListen, listenBrowser, listenServer, serverStt, stopSpeaking]);
  startRef.current = start;

  /** Finish the utterance and send what was heard. */
  const stop = useCallback(() => {
    if (recRef.current) { try { recRef.current.stop(); } catch { /* */ } }
    if (mediaRef.current) mediaRef.current.stop();
  }, []);

  /** Drop the utterance: nothing is sent, and conversation mode waits for a tap. */
  const cancel = useCallback(() => {
    cancelledRef.current = true;
    listenAfterRef.current = false;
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
    voices, voiceURI, setVoiceURI, rate, setRate, conversation, setConversation, provider: serverStt ? 'server' : 'browser',
  };
}
