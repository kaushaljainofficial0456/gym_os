/**
 * Jarvis mode, end to end in the browser layer: a fake speech recogniser
 * says things, and the test checks what reaches the server.
 *  - nothing is sent until "Jarvis";
 *  - "Jarvis, <request>" sends the request (source "wake");
 *  - just "Jarvis" waits for the request;
 *  - after a question, the answer needs no "Jarvis";
 *  - while Jarvis talks, only "Jarvis, stop" counts (its own voice can't
 *    trigger it);
 *  - "Jarvis, go to sleep" turns it off without asking the server.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const chats = [];
let nextReply = null;
let chatDelay = 0;
vi.mock('../src/api.js', () => ({
  getStoredUser: () => ({ id: 'owner-1' }),
  api: vi.fn(async (path, opts = {}) => {
    if (path === '/jarvis/status') return { enabled: true, brain: { mode: 'rules' }, voice: { stt: 'browser', tts: 'browser', engine: 'browser' } };
    if (path.startsWith('/jarvis/audit')) return { audit: [] };
    if (path === '/jarvis/chat') {
      const body = JSON.parse(opts.body);
      chats.push(body);
      if (chatDelay) await new Promise((r) => setTimeout(r, chatDelay));
      const reply = nextReply || { text: `Done: ${body.text}`, speak: `Done: ${body.text}`, items: [{ status: 'ok', actionId: 'payments.pending', title: 'Pending payments' }], ask: null, pending: null };
      nextReply = null;
      return { conversationId: 'c1', reply };
    }
    throw new Error(`unexpected ${path}`);
  }),
}));

/* a recogniser we can make "hear" things */
class FakeSR {
  static all = [];
  constructor() { this.results = []; this.started = false; FakeSR.all.push(this); }
  start() { this.started = true; }
  abort() { if (!this.started) return; this.started = false; setTimeout(() => this.onend?.(), 0); }
  stop() { this.abort(); }
  hear(text, final = true, alternatives = []) {
    const last = this.results[this.results.length - 1];
    const r = Object.assign([{ transcript: text }, ...alternatives.map((t) => ({ transcript: t }))], { isFinal: final });
    if (last && !last.isFinal) this.results[this.results.length - 1] = r; else this.results.push(r);
    this.onresult?.({ resultIndex: 0, results: this.results });
  }
}
const live = () => FakeSR.all.filter((r) => r.started).at(-1);

/* a speaker that finishes at once, or holds until stopped */
const synth = {
  auto: true, queue: [],
  speak(u) { this.queue.push(u); if (this.auto) setTimeout(() => { this.queue = this.queue.filter((x) => x !== u); u.onend?.(); }, 0); },
  cancel() { const q = this.queue.splice(0); q.forEach((u) => u.onerror?.({ error: 'canceled' })); },
  getVoices: () => [],
  addEventListener() {},
};
window.speechSynthesis = synth;
window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };

let wake;
beforeEach(async () => {
  vi.useFakeTimers();
  chats.length = 0;
  chatDelay = 0;
  FakeSR.all = [];
  synth.auto = true;
  synth.queue = [];
  window.SpeechRecognition = FakeSR;
  sessionStorage.clear();
  vi.resetModules();
  wake = await import('../src/pages/jarvis/wake.js');
});
afterEach(() => { wake.turnOff(); vi.useRealTimers(); });

const settle = async (ms = 1000) => { await vi.advanceTimersByTimeAsync(ms); };

describe('Jarvis mode', () => {
  it('hears near misses of "Jarvis" at the start, and not inside ordinary words', () => {
    for (const w of ['jarvus', 'garvis', 'jarvees', 'jarvish', 'Harvis']) expect(wake.nearJarvis(w), w).toBe(true);
    for (const w of ['service', 'travel', 'harvest', 'jar', 'java']) expect(wake.nearJarvis(w), w).toBe(false);
    expect(wake.splitWake('jarvus show pending payments')).toEqual({ woke: true, command: 'show pending payments' });
    expect(wake.splitWake('we went to see garvis yesterday').woke).toBe(false);
  });

  it("uses the recogniser's other guesses: one that heard \"Jarvis\" wakes it, and the rest go to the server", async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    // the best guess missed the name; the second heard it
    live().hear('service show pending payments', true, ['jarvis show pending payments', 'jarvis show spending payments']);
    await settle(1000);
    expect(chats).toHaveLength(1);
    expect(chats[0].text).toBe('show pending payments');
    expect(chats[0].source).toBe('wake');
    expect(chats[0].alts).toEqual(['service show pending payments', 'show spending payments']);
  });

  it('splits the wake word from the request, however it is misheard', () => {
    expect(wake.splitWake('hey jarvis, who owes money?')).toEqual({ woke: true, command: 'who owes money?' });
    expect(wake.splitWake('Jervis open payments')).toEqual({ woke: true, command: 'open payments' });
    expect(wake.splitWake('ok so the service was good').woke).toBe(false);
    expect(wake.splitWake('jarvis').command).toBe('');
  });

  it('listens all the time but acts only on "Jarvis …"', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    const rec = live();
    expect(rec.continuous).toBe(true);
    expect(wake.wakeStore.get().state).toBe('standby');

    rec.hear('so what is the plan for today');
    await settle(2500);
    expect(chats).toHaveLength(0);

    live().hear('Jarvis show pending', false);
    expect(wake.wakeStore.get().state).toBe('awake');
    expect(wake.wakeStore.get().heard).toBe('show pending');
    live().hear('Jarvis show pending payments');
    await settle(1000);
    expect(chats).toEqual([{ text: 'show pending payments', conversationId: null, source: 'wake' }]);
    await settle(500);
    // after the reply, the conversation stays open for a few seconds...
    expect(wake.wakeStore.get().state).toBe('followup');
    expect(wake.wakeStore.get().lastReply.reply.text).toBe('Done: show pending payments');
    // ...then goes back to waiting for "Jarvis"
    await settle(8000);
    expect(wake.wakeStore.get().state).toBe('standby');
  });

  it('after a reply, the owner just carries on talking: no "Jarvis" needed, and it is sent as not addressed', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().hear('Jarvis show pending payments');
    await settle(1500);
    expect(wake.wakeStore.get().state).toBe('followup');
    live().hear('and who checked in today');
    await settle(1500);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments', 'and who checked in today']);
    expect(chats[1].addressed).toBe(false);
    expect(chats[0].addressed).toBeUndefined();
    // said with the name in the open window: addressed
    await settle(500);
    live().hear('Jarvis show plans');
    await settle(1500);
    expect(chats[2]).toMatchObject({ text: 'show plans' });
    expect(chats[2].addressed).toBeUndefined();
  });

  it('a sentence not meant for Jarvis gets no spoken reply, and the conversation closes quietly', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().hear('Jarvis show pending payments');
    await settle(1500);
    const spoken = [];
    const realSpeak = synth.speak.bind(synth);
    synth.speak = (u) => { spoken.push(u.text); realSpeak(u); };
    nextReply = { text: "I didn't catch an action in that.", speak: "I didn't catch an action in that.", items: [{ status: 'unsupported' }], quiet: true };
    live().hear('arre usko bolo kal aana');
    await settle(1500);
    expect(chats.at(-1).addressed).toBe(false);
    expect(spoken.join(' ')).not.toMatch(/didn't catch/);
    expect(wake.wakeStore.get().state).toBe('standby');
    synth.speak = realSpeak;
  });

  it('the owner can turn the open conversation off', async () => {
    wake.setKeepListening(false);
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().hear('Jarvis show pending payments');
    await settle(1500);
    expect(wake.wakeStore.get().state).toBe('standby');
    wake.setKeepListening(true);
  });

  it('"…, Jarvis" at the end of a request works, and "stop" alone cuts Jarvis off', async () => {
    expect(wake.splitWake('show pending payments, Jarvis')).toEqual({ woke: true, command: 'show pending payments' });
    expect(wake.splitWake('Travis, who owes money')).toEqual({ woke: true, command: 'who owes money' });
    expect(wake.splitWake('travis came in today').woke).toBe(false);
    expect(wake.splitWake('hello jarvis open plans')).toEqual({ woke: true, command: 'open plans' });
    await wake.turnOn({ welcome: false });
    await settle(100);
    synth.auto = false;
    live().hear('Jarvis show pending payments');
    await settle(1000);
    expect(wake.wakeStore.get().state).toBe('speaking');
    live().hear('stop');
    await settle(100);
    expect(synth.queue).toHaveLength(0);
    expect(wake.wakeStore.get().state).toBe('standby');
    synth.auto = true;
  });

  it('"Jarvis" alone waits for the request; a question waits for the answer without "Jarvis"', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().hear('Jarvis');
    await settle(1000);
    expect(wake.wakeStore.get().state).toBe('awake');
    expect(chats).toHaveLength(0);
    nextReply = { text: 'How did Kabir pay?', speak: 'How did Kabir pay?', items: [{ status: 'ask', text: 'How did Kabir pay?' }], ask: { question: 'How did Kabir pay?', options: [{ label: 'Cash', value: 'cash' }] }, pending: null };
    await settle(100);
    live().hear('renew kabir for a month');
    await settle(1000);
    expect(chats.map((c) => c.text)).toEqual(['renew kabir for a month']);
    await settle(300);
    expect(wake.wakeStore.get().state).toBe('followup');
    live().hear('cash');
    await settle(1000);
    expect(chats.map((c) => c.text)).toEqual(['renew kabir for a month', 'cash']);
  });

  it('while Jarvis speaks, its own voice is ignored and "Jarvis, stop" cuts it off', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    synth.auto = false; // the answer keeps playing until stopped
    live().hear('Jarvis show pending payments');
    await settle(1000);
    expect(chats).toHaveLength(1);
    expect(wake.wakeStore.get().state).toBe('speaking');
    // what the speakers play comes back through the mic
    live().hear('Done show pending payments');
    live().hear('Jarvis done show pending payments');
    await settle(2000);
    expect(chats).toHaveLength(1);
    expect(wake.wakeStore.get().state).toBe('speaking');
    live().hear('Jarvis stop');
    await settle(300);
    expect(synth.queue).toHaveLength(0);
    expect(wake.wakeStore.get().state).toBe('standby');
    expect(chats).toHaveLength(1);
  });

  it('a new "Jarvis, …" request cuts in while Jarvis talks; its own words coming back do not', async () => {
    expect(wake.isEcho('show pending payments', 'Done: show pending payments')).toBe(true);
    expect(wake.isEcho('who checked in today', 'Done: show pending payments')).toBe(false);
    await wake.turnOn({ welcome: false });
    await settle(100);
    synth.auto = false;
    live().hear('Jarvis show pending payments');
    await settle(1000);
    expect(wake.wakeStore.get().state).toBe('speaking');
    live().hear('Jarvis show pending payments'); // the echo
    await settle(500);
    expect(chats).toHaveLength(1);
    synth.auto = true;
    live().hear('Jarvis who checked in today');
    await settle(1000);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments', 'who checked in today']);
    await settle(500);
    expect(wake.wakeStore.get().state).toBe('followup');
  });

  it('"Jarvis, go to sleep" turns the mode off without asking the server', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().hear('Jarvis go to sleep');
    await settle(1000);
    expect(chats).toHaveLength(0);
    expect(wake.wakeStore.get().on).toBe(false);
    expect(sessionStorage.getItem('jarvis-mode')).toBe(null);
  });

  it('a blocked microphone turns the mode off and says how to fix it', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().onerror({ error: 'not-allowed' });
    expect(wake.wakeStore.get().on).toBe(false);
    expect(wake.wakeStore.get().error).toMatch(/microphone is blocked/i);
  });

  it('answers soon after a finished-sounding request, and waits when the owner is plainly mid-sentence', async () => {
    expect(wake.soundsUnfinished('renew rahul for')).toBe(true);
    expect(wake.soundsUnfinished('remind priya and')).toBe(true);
    expect(wake.soundsUnfinished('show pending payments')).toBe(false);
    await wake.turnOn({ welcome: false });
    await settle(100);
    live().hear('jarvis show pending payments');
    // 700 ms of quiet after the final words ends a request (it was 450 ms,
    // which cut owners off mid-sentence)
    await settle(900);
    expect(chats.map((c) => c.text)).toEqual(['show pending payments']);
    await settle(1000);
    live().hear('jarvis renew rahul for');
    await settle(700);
    expect(chats.length).toBe(1);
    live().hear('3 months');
    await settle(900);
    expect(chats.at(-1).text).toBe('renew rahul for 3 months');
  });

  it('says "one moment" when an answer is slow, and lets it finish before the answer', async () => {
    await wake.turnOn({ welcome: false });
    await settle(100);
    chatDelay = 4000;
    synth.auto = false;
    live().hear('jarvis how do i get more members');
    await settle(900);
    expect(chats.length).toBe(1);
    await settle(1600);
    const said = synth.queue.map((u) => u.text);
    expect(said.join(' ')).toMatch(/^(One moment|Let me check|Just a second|On it|Give me a second)\.$/);
    // the filler finishes, then the answer
    synth.queue.splice(0).forEach((u) => u.onend?.());
    synth.auto = true;
    await settle(3000);
    expect(synth.queue.length).toBe(0);
    expect(wake.wakeStore.get().lastReply?.reply?.text).toMatch(/^Done: how do i get more members/);
  });
});
