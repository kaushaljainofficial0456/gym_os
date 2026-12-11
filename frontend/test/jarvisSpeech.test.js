/**
 * How Jarvis picks a voice and splits a reply for speaking.
 */
import { describe, it, expect } from 'vitest';
import { rankVoices, isNatural, speechParts } from '../src/pages/jarvis/speech.js';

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
