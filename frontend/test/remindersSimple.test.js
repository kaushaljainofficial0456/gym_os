import { describe, expect, it } from 'vitest';
import { balanceLeft, bestVoiceTier, clock, daysText, emptyReminders, needsSetup, readyMessages, sample } from '../src/components/trainer/comms/simple.js';

describe('AI reminders, the simple view', () => {
  it('asks for setup until the rules are confirmed AND somebody may be contacted', () => {
    const done = { settings: { compliance: { accepted_terms: true } }, reach: { call: 2, sms: 0, whatsapp: 0 } };
    expect(needsSetup(done)).toBe(false);
    expect(needsSetup({ ...done, reach: { call: 0, sms: 0, whatsapp: 0 } })).toBe(true);
    expect(needsSetup({ ...done, settings: { compliance: {} } })).toBe(true);
    expect(needsSetup(undefined)).toBe(true);
  });

  it('says calling days and hours the way people do', () => {
    expect(daysText('1111111')).toBe('every day');
    expect(daysText('1111110')).toBe('Mon to Sat');
    expect(daysText('1010100')).toBe('Mon, Wed, Fri');
    expect(daysText('0000000')).toBe('no days picked');
    expect(clock('10:00')).toBe('10 am');
    expect(clock('19:30')).toBe('7:30 pm');
    expect(clock('12:00')).toBe('12 pm');
    expect(clock('')).toBe('');
  });

  it('adds every kind of call minute into one number', () => {
    expect(balanceLeft({ 'voice:standard': 100, 'voice:premium': 20, 'agent:advanced': 2, sms: 3, whatsapp: 0 })).toEqual({ call: 122, whatsapp: 0, sms: 3 });
    expect(balanceLeft(null)).toEqual({ call: 0, whatsapp: 0, sms: 0 });
  });

  it('warns only about reminders that are on and have nothing at all to send with', () => {
    const call = { status: 'active', voice_tier: 'standard', sequence: [{ channel: 'call' }] };
    const both = { ...call, sequence: [{ channel: 'call' }, { channel: 'whatsapp' }] };
    expect(emptyReminders([call], { 'voice:premium': 50 })).toHaveLength(1);   // the wrong quality's minutes do not help
    expect(emptyReminders([both], { whatsapp: 5 })).toHaveLength(0);
    expect(emptyReminders([{ ...call, status: 'paused' }], {})).toHaveLength(0);
  });

  it('starts a new reminder on the call quality the gym has minutes for', () => {
    const p = (tier, available = true) => ({ key: `voice:${tier}`, product: 'voice', tier, available });
    expect(bestVoiceTier([p('premium'), p('standard'), p('basic')], { 'voice:basic': 40 })).toBe('basic');
    expect(bestVoiceTier([p('premium'), p('standard')], {})).toBe('standard');
    expect(bestVoiceTier([p('premium'), p('standard', false)], { 'voice:standard': 9 })).toBe('premium');
    expect(bestVoiceTier([], {})).toBe('standard');
  });

  it('shows a message with real-looking details and leaves unknown ones visible', () => {
    expect(sample('Hi {name}, {gym} misses you. {oops}', 'Iron Forge')).toBe('Hi Rahul, Iron Forge misses you. {oops}');
  });

  it('offers only approved messages, the ones for this reminder first', () => {
    const rows = [
      { group_id: 'a', name: 'Come back', purpose: 'missed_visits', status: 'approved' },
      { group_id: 'b', name: 'Renew', purpose: 'membership_ending', status: 'approved' },
      { group_id: 'c', name: 'Draft', purpose: 'membership_ending', status: 'draft' },
    ];
    expect(readyMessages(rows, 'membership_ending', (t) => t.status === 'approved').map((t) => t.id)).toEqual(['b', 'a']);
  });
});
