/**
 * How Jarvis picks a voice and splits a reply for speaking.
 */
import { describe, it, expect } from 'vitest';
import { rankVoices, isNatural, speechParts, browserChunks } from '../src/pages/jarvis/speech.js';

const V = (name, lang, localService = true) => ({ name, lang, localService, voiceURI: name });

describe('browser voices', () => {
  it('puts natural voices first and Windows\' old robotic voices last', () => {
    const ranked = rankVoices([
      V('Microsoft Ravi - English (India)', 'en-IN'),
      V('Microsoft David - English (United States)', 'en-US'),
      V('Google UK English Male', 'en-GB', false),
      V('Microsoft Ryan Online (Natural) - English (United Kingdom)', 'en-GB', false),
      V('Google Deutsch', 'de-DE', false),
      V('Zarvox', 'en-US'),
    ]).map((v) => v.name);
    expect(ranked[0]).toBe('Microsoft Ryan Online (Natural) - English (United Kingdom)');
    expect(ranked[1]).toBe('Google UK English Male');
    expect(ranked).not.toContain('Google Deutsch');
    expect(ranked.at(-1)).toBe('Zarvox');
    expect(ranked.indexOf('Microsoft Ravi - English (India)')).toBeGreaterThan(1);
  });
  it('marks natural voices', () => {
    expect(isNatural(V('Microsoft Sonia Online (Natural) - English (United Kingdom)', 'en-GB'))).toBe(true);
    expect(isNatural(V('Google UK English Female', 'en-GB'))).toBe(true);
    expect(isNatural(V('Microsoft Zira - English (United States)', 'en-US'))).toBe(false);
  });
});

describe('splitting a reply', () => {
  it('says the first sentence on its own, then the rest together', () => {
    expect(speechParts('Done. Kabir is renewed until 11 January. ₹1,200 was recorded as cash.'))
      .toEqual(['Done. Kabir is renewed until 11 January.', '₹1,200 was recorded as cash.']);
    expect(speechParts('Nobody owes anything right now.')).toEqual(['Nobody owes anything right now.']);
    expect(speechParts('')).toEqual([]);
  });
});

describe('speaking fluently with a browser voice', () => {
  it('joins sentences into as few utterances as the voice allows: every break is an audible pause', () => {
    const text = 'Done. Kabir is renewed until January 11th. 1200 rupees was recorded as cash. Want me to send him a receipt?';
    expect(browserChunks(text, 420)).toEqual([text]);
    const parts = browserChunks(text, 60);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(60);
    expect(parts.join(' ')).toBe(text);
  });
  it('splits a sentence longer than the limit at a comma or space, never mid-word', () => {
    const long = `${'Rahul, Priya, Kabir, Amit, Neha, Rohan, '.repeat(6)}and 4 more.`;
    const parts = browserChunks(long, 80);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(80);
    // put back together with single spaces, it is the sentence: no word was cut
    expect(parts.join(' ')).toBe(long.trim());
  });
});
