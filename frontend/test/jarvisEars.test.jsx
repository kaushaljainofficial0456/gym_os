/**
 * Jarvis mode on the browsers that used to be deaf. Each fake below copies
 * what the real one was measured (or is documented) to do.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const chats = [];
let stt = 'browser';
let clipText = '';
vi.mock('../src/api.js', () => ({
  getStoredUser: () => ({ id: 'owner-1' }),
  api: vi.fn(async (path, opts = {}) => {
    if (path === '/jarvis/status') return { enabled: true, brain: { mode: 'rules' }, voice: { stt, tts: 'browser', engine: 'browser' } };
    if (path.startsWith('/jarvis/audit')) return { audit: [] };
    if (path === '/jarvis/stt') return { text: clipText };
    if (path === '/jarvis/chat') {
      const body = JSON.parse(opts.body);
      chats.push(body);
      return { conversationId: 'c1', reply: { text: 'Done.', speak: 'Done.', items: [], ask: null, pending: null } };
    }
    throw new Error(`unexpected ${path}`);
  }),
}));

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36';
const EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0';
const BRAVE = EDGE.replace(' Edg/142.0.0.0', '');

class FakeSR {
  static all = [];
  static silentAbort = false; // an iPhone: told to stop, never says it has
  static refuse = ''; // ends at once with this error
  constructor() { this.results = []; this.started = false; FakeSR.all.push(this); }
  start(track) {
    this.started = true;
    this.track = track;
    if (FakeSR.refuse) { const error = FakeSR.refuse; setTimeout(() => { if (!this.started) return; this.started = false; this.onerror?.({ error }); this.onend?.(); }, 200); }
  }
  abort() { if (!this.started) return; this.started = false; if (!FakeSR.silentAbort) setTimeout(() => this.onend?.(), 0); }
  end() { this.started = false; this.onend?.(); }
  hear(text, final = true) {
    const r = Object.assign([{ transcript: text }], { isFinal: final });
    const last = this.results.at(-1);
    if (last && !last.isFinal) this.results[this.results.length - 1] = r; else this.results.push(r);
    this.onresult?.({ resultIndex: 0, results: this.results });
  }
}
const live = () => FakeSR.all.filter((r) => r.started).at(-1);
const settle = (ms) => vi.advanceTimersByTimeAsync(ms);
const asDevice = (ua, extra = {}) => {
  for (const [k, v] of Object.entries({ userAgent: ua, brave: undefined, mediaDevices: undefined, wakeLock: undefined, ...extra })) Object.defineProperty(navigator, k, { value: v, configurable: true });
};
const load = async () => { vi.resetModules(); wake = await import('../src/pages/jarvis/wake.js'); return wake; };

const said = [];
const synth = {
  blocked: false, ms: 300, queue: [],
  speak(u) {
    said.push(u.text);
    this.queue.push(u);
    if (this.blocked) return;
    setTimeout(() => u.onstart?.(), 5);
    setTimeout(() => { if (this.queue.includes(u)) { this.queue = this.queue.filter((x) => x !== u); u.onend?.(); } }, this.ms);
  },
  cancel() { const q = this.queue.splice(0); q.forEach((u) => u.onerror?.({ error: 'canceled' })); },
  getVoices: () => [], addEventListener() {},
};
window.speechSynthesis = synth;
window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };

let wake;
const realUA = navigator.userAgent;
beforeEach(() => {
  vi.useFakeTimers();
  chats.length = 0; said.length = 0; stt = 'browser'; clipText = '';
  FakeSR.all = []; FakeSR.silentAbort = false; FakeSR.refuse = '';
  synth.blocked = false; synth.queue = [];
  window.SpeechRecognition = FakeSR;
  sessionStorage.clear();
});
afterEach(() => { wake?.turnOff(); vi.useRealTimers(); asDevice(realUA); delete window.AudioContext; });

/* a microphone and a 16 kHz context, as far as wake.js looks */
function fakeAudio() {
  const made = [];
  const tr = (label) => ({ label, readyState: 'live', stop() { this.readyState = 'ended'; } });
  const node = () => ({ connect() {}, disconnect() {}, getByteTimeDomainData: (b) => b.fill(128), fftSize: 512 });
  window.AudioContext = class {
    constructor(o) { this.sampleRate = o?.sampleRate || 48000; this.state = 'running'; this.currentTime = 0; this.destination = {}; made.push(this); }
    resume() { return Promise.resolve(); }
    close() { this.state = 'closed'; return Promise.resolve(); }
    createMediaStreamSource() { return node(); }
    createAnalyser() { return node(); }
    createMediaStreamDestination() { const t = tr(`fed at ${this.sampleRate}`); return { stream: { getAudioTracks: () => [t] } }; }
    createScriptProcessor() { const n = node(); this.proc = n; return n; }
    createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: {} }; }
    createGain() { return { connect() {}, gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } }; }
  };
  const mic = tr('microphone at 48000');
  return { made, mediaDevices: { getUserMedia: async () => ({ getTracks: () => [mic], getAudioTracks: () => [mic] }) } };
}

describe('Edge', () => {
  it('is given the microphone at 16 kHz: at 48 kHz it only ever answers with empty results', async () => {
    const a = fakeAudio();
    asDevice(EDGE, { mediaDevices: a.mediaDevices });
    await load();
    const on = wake.turnOn({ welcome: false });
    await settle(50); await on;
    expect(live().track.label).toBe('fed at 16000');
  });

  it('empty results are not proof of hearing: after two it goes back to the plain microphone', async () => {
    const a = fakeAudio();
    asDevice(EDGE, { mediaDevices: a.mediaDevices });
    await load();
    const on = wake.turnOn({ welcome: false });
    await settle(50); await on;
    live().hear('');
    live().hear('');
    await settle(100);
    expect(live().track).toBeUndefined();
    live().hear('Jarvis show pending payments');
    await settle(1000);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments']);
  });
});

describe('an iPhone', () => {
  beforeEach(() => asDevice(IPHONE));

  it('listens straight from the tap, without talking first', async () => {
    await load();
    wake.turnOn();
    await settle(0);
    expect(live()).toBeTruthy();
    expect(said.filter((x) => x.trim())).toEqual([]);
  });

  it('a session that never says it stopped does not leave Jarvis deaf', async () => {
    FakeSR.silentAbort = true;
    await load();
    await wake.turnOn();
    await settle(50);
    live().hear('Jarvis show pending payments', false); // never final
    await settle(3500);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments']);
    await settle(2000);
    live().hear('and who checked in today', false);
    await settle(3500);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments', 'and who checked in today']);
  });

  it('does not listen while it talks, and listens again after', async () => {
    synth.ms = 2000;
    await load();
    await wake.turnOn();
    await settle(50);
    live().hear('Jarvis show pending payments');
    await settle(900);
    expect(wake.wakeStore.get().state).toBe('speaking');
    expect(live()).toBeUndefined();
    await settle(2200);
    expect(wake.wakeStore.get().state).toBe('followup');
    expect(live()).toBeTruthy();
    synth.ms = 300;
  });

  it('a voice the phone blocks is not waited for', async () => {
    synth.blocked = true;
    await load();
    await wake.turnOn();
    await settle(50);
    live().hear('Jarvis show pending payments');
    await settle(6000);
    expect(wake.wakeStore.get().state).not.toBe('speaking');
    expect(live()).toBeTruthy();
  });

  it('says to turn on Dictation when that is what is missing', async () => {
    FakeSR.refuse = 'service-not-allowed';
    await load();
    await wake.turnOn();
    await settle(400);
    expect(wake.wakeStore.get()).toMatchObject({ on: false, state: 'error' });
    expect(wake.wakeStore.get().error).toMatch(/Enable Dictation/);
  });

  it('keeps the screen on while it listens', async () => {
    const release = vi.fn();
    asDevice(IPHONE, { wakeLock: { request: vi.fn(async () => ({ release, addEventListener() {} })) } });
    await load();
    await wake.turnOn();
    await settle(50);
    expect(navigator.wakeLock.request).toHaveBeenCalledWith('screen');
    wake.turnOff();
    expect(release).toHaveBeenCalled();
  });
});

describe('an Android phone', () => {
  beforeEach(() => asDevice(ANDROID));

  it('one sentence per session: "Jarvis" in one, the request in the next', async () => {
    await load();
    await wake.turnOn();
    await settle(50);
    expect(live().continuous).toBe(false);
    live().hear('Jarvis');
    live().end();
    await settle(1600); // the pause after the bare name runs out in the new session
    live().hear('who owes money');
    await settle(1000);
    expect(chats.map((c) => c.text)).toEqual(['who owes money']);
  });

  it('a request paused in the middle is put back together', async () => {
    await load();
    await wake.turnOn();
    await settle(50);
    live().hear('Jarvis renew Rahul for');
    live().end();
    await settle(400);
    live().hear('three months');
    await settle(1000);
    expect(chats.map((c) => c.text)).toEqual(['renew Rahul for three months']);
  });

  it('results that repeat what came before are not said twice', async () => {
    await load();
    await wake.turnOn();
    await settle(50);
    for (const t of ['Jarvis', 'Jarvis show', 'Jarvis show pending payments']) live().hear(t);
    await settle(1500);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments']);
    await settle(1000);
    for (const t of ['and', 'and who', 'and who came today']) live().hear(t);
    await settle(1500);
    expect(chats.at(-1).text).toBe('and who came today');
  });
});

describe('Brave (a recogniser with no service behind it)', () => {
  it('without a speech service: says so at once, and where it works', async () => {
    asDevice(BRAVE, { brave: { isBrave: async () => true } });
    await load();
    await wake.turnOn();
    await settle(400);
    expect(wake.wakeStore.get().error).toMatch(/Brave blocks.*Chrome or Edge/);
    expect(FakeSR.all).toHaveLength(0);
  });

  it('with one: cuts out each sentence on the device and acts on "Jarvis …"', async () => {
    const a = fakeAudio();
    stt = 'server';
    asDevice(BRAVE, { brave: { isBrave: async () => true }, mediaDevices: a.mediaDevices });
    await load();
    const on = wake.turnOn({ welcome: false });
    await settle(500); await on;
    expect(wake.wakeStore.get()).toMatchObject({ on: true, state: 'standby', ear: 'server' });
    const proc = a.made.find((c) => c.proc).proc;
    const say = async (secs, loud) => {
      for (let t = 0; t < secs; t += 2048 / 48000) proc.onaudioprocess({ inputBuffer: { getChannelData: () => Float32Array.from({ length: 2048 }, (_, i) => loud * Math.sin(i / 9)) } });
      await settle(50);
    };
    clipText = 'So how was the weekend?';
    await say(1, 0.001); await say(1.5, 0.2); await say(1, 0.001);
    expect(wake.wakeStore.get().overheard).toBe('So how was the weekend?');
    expect(chats).toHaveLength(0);
    clipText = 'Jarvis, show pending payments.';
    await say(1.5, 0.2); await say(1, 0.001);
    await settle(400);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments.']);
  });

  it('stops by itself after a quarter of an hour without "Jarvis"', async () => {
    const a = fakeAudio();
    stt = 'server';
    asDevice(BRAVE, { brave: { isBrave: async () => true }, mediaDevices: a.mediaDevices });
    await load();
    const on = wake.turnOn({ welcome: false });
    await settle(500); await on;
    await settle(14 * 60_000);
    expect(wake.wakeStore.get().on).toBe(true);
    await settle(2 * 60_000);
    expect(wake.wakeStore.get()).toMatchObject({ on: false, state: 'paused', resumable: true });
  });
});

describe('cutting sentences out of sound', () => {
  const block = (loud) => Float32Array.from({ length: 800 }, (_, i) => loud * Math.sin(i / 3)); // 50 ms
  it('keeps the moment before the voice, ends after a pause, ignores a click and steady noise', async () => {
    const { sentenceCutter, toWav } = await import('../src/pages/jarvis/clipEar.js');
    const got = [];
    const cut = sentenceCutter({ onSentence: (c) => got.push(c) });
    const feed = (n, loud) => { for (let i = 0; i < n; i += 1) cut.push(block(loud)); };
    feed(20, 0.002);
    feed(1, 0.4); feed(20, 0.002); // a click
    expect(got).toHaveLength(0);
    feed(24, 0.3); feed(20, 0.002); // 1.2 s of voice
    expect(got).toHaveLength(1);
    const secs = got[0].reduce((a, b) => a + b.length, 0) / 16000;
    expect(secs).toBeGreaterThan(1.9); // 0.45 before + 1.2 + 0.75 after
    expect(secs).toBeLessThan(2.6);
    expect(new TextDecoder().decode(toWav(got[0]).subarray(0, 4))).toBe('RIFF');
    feed(600, 0.05); // a fan: at first maybe a sentence, then it is the room
    const before = got.length;
    feed(1200, 0.05);
    expect(got.length).toBe(before);
  });
});
