// ============================================================
// ONE CALL -- Plivo's audio stream <-> Sarvam STT -> LLM -> Sarvam TTS.
//
// Everything the call says or does comes from Barbell: the prompt, greeting,
// voice and tools are fetched once when the stream opens; every action is a
// backend tool (which enforces consent); the result goes back to Barbell,
// which derives the outcome and summary. This class only runs the turns.
//
// Plivo stream events in: start, media, playedStream, clearedAudio, dtmf.
// Out: playAudio (μ-law 8 kHz, base64, ≤12 KB of audio per message),
// checkpoint (to learn when a reply finished playing), clearAudio (barge-in).
// Nothing here logs a phone number or anything the member said.
// ============================================================
import { sentences } from './tts.js';
import { systemPrompt, llmTurn, llmAnalyse } from './llm.js';
import { mulawMs } from './mulaw.js';

const CHUNK = 12_000;                 // μ-law bytes per playAudio (1.5 s; ~16 KB as base64)
const BCP = { en: 'en-IN', hi: 'hi-IN', kn: 'kn-IN', ta: 'ta-IN', te: 'te-IN', mr: 'mr-IN', bn: 'bn-IN', gu: 'gu-IN', ml: 'ml-IN', pa: 'pa-IN' };
const LINES = {
  still: { en: 'Are you still there?', hi: 'क्या आप अभी भी लाइन पर हैं?' },
  sorry: { en: 'Sorry, could you say that again?', hi: 'माफ़ कीजिए, क्या आप फिर से बोल सकते हैं?' },
  bye: { en: 'Thank you for your time. Have a great day!', hi: 'आपके समय के लिए धन्यवाद। आपका दिन शुभ हो!' },
  timeUp: { en: 'I need to end the call now. Thank you, and have a great day!', hi: 'मुझे अब कॉल समाप्त करनी होगी। धन्यवाद, आपका दिन शुभ हो!' },
  handoff: { en: 'Sorry, I am having trouble right now. Someone from the gym will call you back. Thank you!', hi: 'माफ़ कीजिए, अभी कुछ दिक्कत है। जिम से कोई आपको वापस कॉल करेगा। धन्यवाद!' },
};
const ARG_STRINGS = ['when_text', 'date', 'time', 'reason'];
// Endings after which the service hangs up itself (the member heard a goodbye).
// Any other ending just closes the stream, and Plivo plays its short apology.
const GRACEFUL = new Set(['completed', 'silence', 'time_limit', 'shutdown', 'stt_failed', 'llm_failed']);
const TTS_TIMEOUT_MS = 8000;
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms} ms`)), ms))]);
const ENDING_TOOLS = new Set(['stop_calls', 'wrong_number']);
const pct = (arr, p) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };

export class CallSession {
  constructor({ ws, token, cfg, deps, log = () => {}, metrics = null, now = () => Date.now() }) {
    Object.assign(this, { ws, token, cfg, deps, now });
    this.metrics = metrics;
    this.log = (msg, fields = {}) => log(msg, { job: this.session?.job_id || null, call: this.callId || null, ...fields });
    this.transcript = [];
    this.messages = [];
    this.queue = [];
    this.tools = [];
    this.usage = { ttsChars: 0, llmIn: 0, llmOut: 0, llmModel: null };
    this.latency = { response: [], llm: [], tts: [], stt: [] };
    this.timers = new Set();
    this.speechGen = 0;
    this.markSeq = 0;
    this.closed = false;
    this.onClosed = () => {};
  }

  /* ---------------- Plivo events ---------------- */

  handleMessage(raw) {
    let e;
    try { e = JSON.parse(String(raw)); } catch { return; }
    try {
      if (e.event === 'start') this.start(e.start || {}).catch((err) => this.fail('start', err));
      else if (e.event === 'media') this.stt?.send(e.media?.payload);
      else if (e.event === 'playedStream') this.onPlayed(e.name);
      else if (e.event === 'stop') this.end('member_hung_up');
    } catch (err) { this.fail('message', err); }
  }

  send(obj) {
    if (this.closed || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify(obj));
  }

  timer(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); if (!this.closed) fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  /* ---------------- the call ---------------- */

  async start(start) {
    if (this.t0) return;
    this.t0 = this.now();
    this.streamId = start.streamId || null;
    this.callId = start.callId || null;
    const s = await this.deps.barbell.session(this.token);
    if (!s || s.error) {
      this.log('session_refused', { reason: s?.error || 'unknown' });
      this.metrics?.inc('session_refused');
      return this.end('refused', { report: false });
    }
    this.session = s;
    this.lang = s.language || 'en';
    this.voice = s.voice || 'priya';
    this.messages = [{ role: 'system', content: systemPrompt(s) }];
    this.stt = this.deps.openStt({
      key: this.cfg.sarvam.key, url: this.cfg.sarvam.sttUrl, model: this.cfg.sarvam.sttModel,
      language: (s.switch_languages || []).length ? 'auto' : (BCP[this.lang] || 'en-IN'),
      streamType: this.cfg.sarvam.streamType, silenceMs: this.cfg.sarvam.silenceMs,
      onEvent: (ev) => this.onStt(ev), log: (m, f) => this.log(m, f),
    });
    const max = Math.max(60, Number(s.max_seconds) || 180);
    this.timer(() => this.timeUp(), (max - 12) * 1000);
    this.timer(() => this.end('time_limit'), max * 1000);
    this.log('call_started', { max_seconds: max });
    await this.say(s.first_message || LINES.bye.en, { record: true });
    this.messages.push({ role: 'assistant', content: JSON.stringify({ say: s.first_message, tool: null, end: false, intent: null }) });
  }

  onStt(ev) {
    if (this.closed) return;
    if (ev.type === 'speech_start') {
      this.clearSilence();
      if (this.speaking && !this.ending) this.bargeIn();
    } else if (ev.type === 'speech_end') {
      this.speechEndAt = this.now();
    } else if (ev.type === 'final') {
      const text = String(ev.text || '').trim();
      if (this.speechEndAt) this.latency.stt.push(this.now() - this.speechEndAt);
      if (!text) return;
      this.queue.push(text);
      this.pump();
    } else if (ev.type === 'error' && ev.fatal) {
      if (this.ending) return;
      this.metrics?.inc('errors.stt');
      this.log('stt_failed', { code: ev.code || null });
      this.ending = true;
      // A person is asked to call back BEFORE the member is told so.
      this.tool('request_person', { reason: 'the call could not hear the member' })
        .then(() => this.say(LINES.handoff[this.lang] || LINES.handoff.en, { end: true, record: true, reason: 'stt_failed', force: true }))
        .catch(() => this.end('stt_failed'));
    }
  }

  async pump() {
    if (this.busy || this.ending || this.closed) return;
    this.busy = true;
    try {
      while (this.queue.length && !this.ending && !this.closed) {
        const text = this.queue.splice(0).join(' ');
        await this.turn(text);
      }
    } catch (err) {
      this.fail('turn', err);
    } finally {
      this.busy = false;
    }
  }

  async turn(text) {
    this.transcript.push({ role: 'member', text, secs: this.secs() });
    this.messages.push({ role: 'user', content: text });
    this.metrics?.inc('turns');
    for (let hops = 0; hops < 3; hops++) {
      let r;
      try {
        r = await llmTurn({ ...this.cfg.llm, messages: this.trimmed(), chat: this.deps.chat });
      } catch (err) {
        this.addUsage(err.usage);
        this.metrics?.inc('errors.llm');
        this.llmFailures = (this.llmFailures || 0) + 1;
        this.log('llm_failed', { attempt: this.llmFailures, message: String(err.message).slice(0, 120) });
        if (this.llmFailures === 1) return this.say(LINES.sorry[this.lang] || LINES.sorry.en, { record: true });
        // Twice in a row: hand the member to a person, promise nothing else.
        await this.tool('request_person', { reason: 'the AI could not continue the call' });
        return this.say(LINES.handoff[this.lang] || LINES.handoff.en, { end: true, reason: 'llm_failed' });
      }
      this.llmFailures = 0;
      this.addUsage(r.usage, r.model);
      this.latency.llm.push(r.ms);
      if (r.data.intent) this.intent = r.data.intent;
      this.messages.push({ role: 'assistant', content: JSON.stringify(r.data) });
      if (r.data.tool && hops < 2) {
        const out = await this.tool(r.data.tool.name, r.data.tool.args);
        this.messages.push({ role: 'user', content: `[tool] ${r.data.tool.name}: ${JSON.stringify(out).slice(0, 600)}` });
        continue;
      }
      if (r.data.say) return this.say(r.data.say, { end: r.data.end || this.mustEnd, record: true });
      if (r.data.end || this.mustEnd) return this.say(LINES.bye[this.lang] || LINES.bye.en, { end: true, record: true });
      return undefined;
    }
    return undefined;
  }

  /** Run a backend tool. Only tools Barbell offered for this call, with clean arguments. */
  async tool(name, rawArgs = {}) {
    const offered = (this.session?.tools || []).some((t) => t.name === name);
    if (!offered) return { status: 'error', say: 'That action is not available on this call.' };
    const args = {};
    for (const k of ARG_STRINGS) if (typeof rawArgs[k] === 'string') args[k] = rawArgs[k].slice(0, 300);
    if (rawArgs.confirmed === true) args.confirmed = true;
    let out;
    try {
      out = await this.deps.barbell.tool(name, args, { toolKey: this.session.tool_key, followupJob: this.session.followup_job });
    } catch (err) {
      this.metrics?.inc('errors.barbell');
      this.log('tool_failed', { tool: name, message: String(err.message).slice(0, 120) });
      out = { status: 'error', say: 'The gym system could not be reached. Do not say anything was booked or changed.' };
    }
    this.tools.push({ tool: name, result: out?.status || 'error' });
    if (ENDING_TOOLS.has(name) && out?.status === 'done') this.mustEnd = true;
    return out;
  }

  /**
   * Speak: sentence by sentence through TTS, played as soon as each is
   * ready. A barge-in (the member talks over it) stops what is left.
   */
  async say(text, { end = false, record = false, cacheable = false, reason = 'completed', force = false } = {}) {
    if (this.closed || (this.ending && !force && !end)) return;
    const t = String(text || '').trim();
    if (!t) return;
    if (record) this.transcript.push({ role: 'agent', text: t, secs: this.secs() });
    const gen = ++this.speechGen;
    this.speaking = true;
    this.clearSilence();
    let first = true;
    for (const part of sentences(t)) {
      if (gen !== this.speechGen || this.closed) return;
      const t1 = this.now();
      let r = null;
      for (let attempt = 0; attempt < 2 && !r; attempt++) {
        try { r = await withTimeout(this.deps.synth({ text: part, language: this.lang, voice: this.voice, cacheable }), TTS_TIMEOUT_MS, 'speech'); } catch (err) {
          this.metrics?.inc('errors.tts');
          this.log('tts_failed', { attempt: attempt + 1, message: String(err.message).slice(0, 120) });
        }
      }
      if (!r) {
        // The AI cannot speak: a person is asked to call back, and the stream is
        // closed so Plivo's own apology plays and ends the call.
        // (Not after a goodbye: that conversation had already concluded.)
        if (!this.ending && !end) {
          this.ending = true;
          await this.tool('request_person', { reason: 'the call audio failed' });
        }
        return this.end('tts_failed');
      }
      this.usage.ttsChars += r.chars || 0;
      this.latency.tts.push(this.now() - t1);
      if (gen !== this.speechGen || this.closed) return;
      this.play(r.mulaw);
      if (first && this.speechEndAt) { this.latency.response.push(this.now() - this.speechEndAt); this.speechEndAt = null; }
      first = false;
    }
    const mark = `m${++this.markSeq}`;
    this.send({ event: 'checkpoint', streamId: this.streamId, name: mark });
    this.pendingMark = mark;
    const playMs = Math.max(0, (this.playingUntil || 0) - this.now());
    if (end) {
      this.ending = true;
      this.endMark = mark;
      this.endReason = reason;
      this.timer(() => this.end(this.endReason), playMs + 4000);   // if the checkpoint never comes back
    } else {
      this.timer(() => { if (this.pendingMark === mark) this.onPlayed(mark); }, playMs + 2000);
    }
  }

  play(mulaw) {
    for (let i = 0; i < mulaw.length; i += CHUNK) {
      this.send({ event: 'playAudio', media: { contentType: 'audio/x-mulaw', sampleRate: 8000, payload: mulaw.subarray(i, i + CHUNK).toString('base64') } });
    }
    this.playingUntil = Math.max(this.now(), this.playingUntil || 0) + mulawMs(mulaw.length);
  }

  onPlayed(name) {
    if (name === this.endMark) return this.end(this.endReason);
    if (name === this.pendingMark) {
      this.pendingMark = null;
      this.speaking = false;
      this.armSilence();
    }
    return undefined;
  }

  bargeIn() {
    this.speechGen += 1;
    this.send({ event: 'clearAudio', streamId: this.streamId });
    this.speaking = false;
    this.pendingMark = null;
    this.playingUntil = this.now();
    this.metrics?.inc('barge_ins');
  }

  armSilence() {
    this.clearSilence();
    if (this.ending || this.closed) return;
    this.silenceTimer = this.timer(() => this.onSilence(), this.cfg.silenceSecs * 1000);
  }

  clearSilence() {
    if (this.silenceTimer) { clearTimeout(this.silenceTimer); this.timers.delete(this.silenceTimer); this.silenceTimer = null; }
  }

  async onSilence() {
    if (this.busy || this.ending || this.closed) return;
    if (!this.askedStillThere) {
      this.askedStillThere = true;
      await this.say(LINES.still[this.lang] || LINES.still.en, { cacheable: true, record: true });
    } else {
      await this.say(LINES.bye[this.lang] || LINES.bye.en, { end: true, cacheable: true, record: true, reason: 'silence' });
    }
  }

  async timeUp() {
    if (this.ending || this.closed) return;
    this.queue = [];
    await this.say(LINES.timeUp[this.lang] || LINES.timeUp.en, { end: true, cacheable: true, record: true, reason: 'time_limit' });
  }

  /** The draining service ends the call politely. */
  async shutdown() {
    if (this.closed) return;
    if (!this.ending && this.session) {
      try { await this.say(LINES.timeUp[this.lang] || LINES.timeUp.en, { end: true, cacheable: true, record: true, reason: 'shutdown' }); } catch { /* ending anyway */ }
      await new Promise((r) => setTimeout(r, Math.min(6000, Math.max(0, (this.playingUntil || 0) - this.now()) + 500)));
    }
    await this.end('shutdown');
  }

  fail(where, err) {
    this.metrics?.inc(`errors.${where}`);
    this.log('session_error', { where, message: String(err?.message || err).slice(0, 160) });
    if (!this.closed) this.end(`error_${where}`);
  }

  async end(reason, { report = true } = {}) {
    if (this.closed) return;
    this.closed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    try { this.stt?.close(); } catch { /* gone */ }
    if (this.callId && GRACEFUL.has(reason) && this.deps.hangup) {
      try { await this.deps.hangup(this.callId); } catch (err) { this.log('hangup_failed', { message: String(err.message).slice(0, 120) }); }
    }
    try { if (this.ws.readyState === 1) this.ws.close(1000); } catch { /* gone */ }
    this.metrics?.inc(`ended.${reason}`);
    this.log('call_ended', { reason, secs: this.secs(), turns: this.transcript.filter((t) => t.role === 'member').length });
    if (report && this.session) await this.report(reason);
    this.onClosed();
  }

  async report(reason) {
    if (this.reported) return;
    this.reported = true;
    let a = {};
    if (this.transcript.some((t) => t.role === 'member')) {
      try {
        const r = await llmAnalyse({ ...this.cfg.llm, session: this.session, transcript: this.transcript, chat: this.deps.chat });
        a = r.data || {};
        this.addUsage(r.usage);
      } catch (err) {
        this.metrics?.inc('errors.analysis');
        this.log('analysis_failed', { message: String(err.message).slice(0, 120) });
      }
    }
    const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
    const body = {
      followup_job: this.session.followup_job,
      call_id: this.callId,
      status: 'completed',
      // The stream opened, so the call was answered: at least one second
      // (Plivo bills it, and Barbell must not record it as never connected).
      duration_secs: this.t0 ? Math.max(1, Math.ceil((this.now() - this.t0) / 1000)) : 0,
      outcome: str(a.outcome) || (this.transcript.some((t) => t.role === 'member') ? null : 'no_conversation'),
      intent: str(a.intent) || this.intent || null,
      summary: str(a.reason),
      renewal_interest: str(a.renewal_interest),
      unanswered_question: str(a.unanswered_question),
      objection: str(a.objection),
      understood: a.understood === false || a.understood === 'false' ? false : a.understood === true || a.understood === 'true' ? true : null,
      transcript: this.transcript,
      stt_secs: this.stt ? (this.stt.billedSecs() ?? this.stt.sentSecs()) : 0,
      tts_chars: this.usage.ttsChars,
      llm_input_tokens: this.usage.llmIn,
      llm_output_tokens: this.usage.llmOut,
      llm_model: this.usage.llmModel,
      latency: {
        response_p50_ms: pct(this.latency.response, 50), response_p95_ms: pct(this.latency.response, 95),
        llm_p50_ms: pct(this.latency.llm, 50), tts_p50_ms: pct(this.latency.tts, 50), stt_final_p50_ms: pct(this.latency.stt, 50),
        turns: this.latency.response.length,
      },
      error: ['completed', 'member_hung_up', 'silence', 'time_limit', 'shutdown'].includes(reason) ? null : reason,
    };
    for (const v of this.latency.response) this.metrics?.observe('response_ms', v);
    try {
      const ok = await this.deps.barbell.result(body);
      if (!ok) this.log('result_refused', {});
    } catch (err) {
      this.metrics?.inc('errors.result');
      this.log('result_failed', { message: String(err.message).slice(0, 120) });
    }
  }

  addUsage(u, model) {
    if (u?.input) this.usage.llmIn += u.input;
    if (u?.output) this.usage.llmOut += u.output;
    if (model) this.usage.llmModel = model;
  }

  /** Keep the system prompt and the last 16 messages: bounded tokens on a long call. */
  trimmed() {
    return this.messages.length <= 17 ? this.messages : [this.messages[0], ...this.messages.slice(-16)];
  }

  secs() { return this.t0 ? Math.round((this.now() - this.t0) / 1000) : 0; }
}
