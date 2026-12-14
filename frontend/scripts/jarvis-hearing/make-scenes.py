"""Jarvis hearing check, step 2: the requests as three scenes, each a few
minutes of an owner talking to Jarvis with pauses between requests:
  clean   - as spoken
  quiet   - 20 dB quieter (across the room, or a soft voice)
  noisy   - over gym music: a beat, a bass line, chords and hiss, 6 dB under the voice
Writes scene_<name>.wav and scene_<name>.json (when each request starts).
  python scripts/jarvis-hearing/make-scenes.py [folder]   (needs numpy)
"""
import json, os, sys, tempfile, wave
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
D = sys.argv[1] if len(sys.argv) > 1 else os.path.join(tempfile.gettempdir(), 'jarvis-hearing')
SR = 16000
reqs = json.load(open(os.path.join(HERE, 'requests.json')))

def read(p):
    with wave.open(p) as w:
        assert w.getframerate() == SR and w.getnchannels() == 1, p
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768

def write(p, x):
    with wave.open(p, 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())

def trim(x):
    nz = np.nonzero(np.abs(x) > 0.01)[0]
    return x[max(0, nz[0] - 800): nz[-1] + 800]

# 10 s before the first request; 7 s between requests (Jarvis answers in
# them); 13 s around the one that isn't for Jarvis, so it lands after the
# open conversation has ended.
LEAD, GAP, LONG = 10.0, 7.0, 13.0
voices = [trim(read(os.path.join(D, f"voice_{r['id']}.wav"))) for r in reqs]
parts, timeline, t = [np.zeros(int(LEAD * SR), np.float32)], [], LEAD
for i, (r, v) in enumerate(zip(reqs, voices)):
    if r['action'] is None or (i + 1 < len(reqs) and reqs[i + 1]['action'] is None):
        parts.append(np.zeros(int((LONG - GAP) * SR), np.float32)); t += LONG - GAP
    timeline.append({'id': r['id'], 'start': round(t, 2), 'end': round(t + len(v) / SR, 2), 'said': r['ssml'], 'action': r['action']})
    parts += [v, np.zeros(int(GAP * SR), np.float32)]
    t += len(v) / SR + GAP
clean = np.concatenate(parts)
voice_rms = np.sqrt(np.mean(np.concatenate(voices) ** 2))

def gym_music(n):
    rng = np.random.default_rng(7)
    tt = np.arange(n) / SR
    beat = np.zeros(n, np.float32)
    for k in range(int(n / SR / 0.5)):  # 120 bpm kick
        s = int(k * 0.5 * SR); L = min(int(0.15 * SR), n - s)
        beat[s:s + L] += np.sin(2 * np.pi * 55 * np.arange(L) / SR) * np.exp(-np.arange(L) / (0.03 * SR))
    bass = 0.4 * np.sin(2 * np.pi * (82 + 20 * (np.floor(tt / 2) % 3)) * tt)
    chords = 0.15 * sum(np.sin(2 * np.pi * f * tt) for f in (330, 415, 494)) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.25 * tt))
    white = rng.standard_normal(n).astype(np.float32)
    pink = np.cumsum(white); pink -= np.convolve(pink, np.ones(400) / 400, 'same'); pink /= np.max(np.abs(pink)) + 1e-9
    x = beat + bass + chords + 0.5 * pink + 0.08 * white
    return x / np.sqrt(np.mean(x ** 2))

scenes = {'clean': clean, 'quiet': clean * 0.1, 'noisy': clean + gym_music(len(clean)) * voice_rms * 10 ** (-6 / 20)}
for name, x in scenes.items():
    write(os.path.join(D, f'scene_{name}.wav'), x)
    json.dump({'scene': name, 'seconds': round(len(x) / SR, 1), 'timeline': timeline}, open(os.path.join(D, f'scene_{name}.json'), 'w'), indent=1)
print(f"Made {', '.join(scenes)} ({round(len(clean) / SR)} s each) in {D}")
