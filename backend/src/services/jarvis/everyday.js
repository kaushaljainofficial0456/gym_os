/**
 * Requests about the owner's own life, not the gym: "freeze my account",
 * "turn off the speakers", "change my house lights to blue", "share my
 * location with Noel", "set a reminder to pay my taxes".
 *
 * Found by planning 56,742 everyday assistant requests that have nothing to
 * do with a gym (CLINC150 and Amazon's MASSIVE, English and Hindi; used to
 * test only): Jarvis planned a member change for 1,715 of them -- each one
 * still behind Confirm, but each one wrong.
 *
 * A plan is dropped as outside Gym OS only when the sentence has an
 * everyday word AND no gym word at all. Words a gym uses every day (phone,
 * email, card, bank, cash, package, door, event, birthday) are not everyday
 * words here, so "change Rahul's phone", "paid by card", "wish Rahul a happy
 * birthday" are untouched.
 */
import { hasDevanagari, devanagariToLatin } from './hinglish.js';

const EVERYDAY = new RegExp('\\b(?:' + [
  'lights?', 'lamps?', 'bulbs?', 'sockets?', 'smart ?plugs?', 'plugs?', 'speakers?', 'tv', 'television', 'fans?', 'air ?conditioner', 'heater', 'thermostat',
  'roomba', 'vacuum', 'oven', 'microwave', 'kettle', 'coffee', 'recipes?', 'cooking', 'cookies', 'groceries', 'grocery', 'shopping list',
  'music', 'songs?', 'playlists?', 'albums?', 'podcasts?', 'audiobooks?', 'novel', 'books?', 'radio', 'volume', 'playback', 'movies?', 'films?', 'netflix', 'youtube', 'spotify',
  'alarms?', 'wake me', 'weather', 'forecast', 'temperature', 'raining', 'umbrella', 'news', 'headlines', 'stocks?', 'dow', 'bitcoin',
  'taxes', 'tax return', 'irs', 'mortgage', 'loan', 'insurance', 'funds', 'overdraft', 'chase', 'capital one', 'credit union', 'wells fargo', 'credit score',
  'traffic', 'directions', 'uber', 'lyft', 'taxi', 'flights?', 'airport', 'hotel', 'reservations?', 'restaurant', 'dinner', 'trip', 'vacation', 'passport', 'tourists?',
  'meeting', 'reminder list', 'my reminders', 'calendar', 'appointment with my', 'facebook', 'twitter', 'tweet', 'instagram post', 'whatsapp status',
  'accent', 'translate', 'in spanish', 'in french', 'in italian', 'jokes?', 'riddle', 'poem', 'dice', 'coin', 'house', 'kitchen', 'bedroom', 'bathroom', 'garage',
  'car', 'tyres?', 'tires?', 'oil change', 'gas tank', 'laptop', 'computer', 'printer',
  'my (?:\\w+ ){0,3}account', 'my (?:pin|password|location|credit|debit|bank|name|car|house|home|order)', 'your (?:name|voice|accent)',
  'my (?:friend|friends|wife|husband|mom|mother|dad|father|parents|boss|brother|sister|son|daughter|kids?|girlfriend|boyfriend|family)', 'in laws?',
  'mom', 'mum', 'mummy', 'dad', 'daddy', 'papa', 'grandma', 'grandpa', 'olly', 'alexa', 'siri', 'cortana', 'google assistant', 'ok google',
  'set (?:a |an )?reminder', 'add (?:a |an )?reminder', 'create (?:a |an )?reminder', 'reminder for (?:this|that)', 'emails', 'inbox', 'new email', 'my email',
  'whisper mode', 'voice', 'celsius', 'celcius', 'fahrenheit', 'freezer', 'pizza', 'eggs', 'apples', '(?:off|from) (?:the |my )?(?:shopping )?list', '(?:add|put|write)\\b.{0,30}\\bto[- ]?do list', 'to[- ]?do list,? (?:add|put)', 'list of things to do', 'pto',
  'retirement', 'oil', 'events?', 'party', 'new year', 'contacts', 'audio', 'smart', 'device',
  // Hindi, as read from Devanagari or said in Hinglish
  'batti', 'bati', 'battiyon', 'battiyo', 'battiyaan', 'laaits?', 'laait', 'lainp', 'pankha', 'gaana', 'gana', 'gaane', 'mausam', 'barish', 'khana banana',
  'rimaaindar', 'rimaindar', 'anusmaarak', 'miting', 'kaar', 'ghar', 'bedrum', 'kamre', 'kamra', 'rasoi', 'purvaanumaan', 'taapmaan', 'samaachaar', 'alaarm',
].join('|') + ')\\b', 'i');

// nouns only: a bank account can be frozen and a credit card renewed too
const GYM = /\b(?:members?|membership|memberships|plans?|packages?|trainers?|coach|pt|personal training|payments?|fees?|dues|renewals?|gym|clients?|leads?|enquir\w*|inquir\w*|check(?:ed)?[- ]?ins?|attendance|batch|diet|workouts?|salary|salaries|staff|rs\.?|rupees?|inr|monthly|quarterly|half[- ]yearly|yearly|annual|revenue|collection|outstanding|everyone|all of them|all those|sab(?:ko|hi)?|sadasya|jim|expir\w*|campaigns?|agenda)\b|₹|\d{3,}/i;

/** A gym noun in the sentence: member, plan, fee, trainer, gym... */
export const hasGymWord = (text) => GYM.test(lower(text));

/** True when the sentence is about the owner's own life, not the gym. */
export function aboutEverydayLife(text) {
  const t = lower(text);
  return EVERYDAY.test(t) && !GYM.test(t);
}

/** An everyday word ("whisper mode", "the speakers") in what was taken as a name. */
export const everydayWords = (text) => EVERYDAY.test(lower(text));

function lower(text) {
  let t = String(text || '');
  if (hasDevanagari(t)) t = devanagariToLatin(t);
  return t.toLowerCase().replace(/[’‘]/g, "'");
}
