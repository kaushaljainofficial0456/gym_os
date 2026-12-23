/**
 * WHAT THIS DEVICE CAN HEAR WITH -- and, when it can't, what to do about it
 * in one plain sentence. Shared by Jarvis mode and the tap-to-talk button.
 */
const ua = () => (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');

export const isIOS = () => /iPhone|iPad|iPod/i.test(ua()) || (/Macintosh/.test(ua()) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
export const isAndroid = () => /Android/i.test(ua());
export const isPhone = () => isIOS() || isAndroid();
export const isEdge = () => /Edg\//.test(ua());
/** Chrome or Edge on a computer: the ones that take a microphone track. */
export const desktopChromium = () => /Chrome\/|Edg\//.test(ua()) && !/Mobile/i.test(ua()) && !isPhone();
// Brave has the recogniser but not the service behind it: every session
// ends at once with a "network" error.
export const isBrave = () => typeof navigator !== 'undefined' && !!navigator.brave;
/* An app's built-in browser (the Claude app's pane, other Electron shells)
   usually has no microphone at all. */
const embedded = () => /\b(?:Electron|Claude)\//.test(ua());
const standalone = () => { try { return navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches; } catch { return false; } };
const iosOther = () => isIOS() && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|DuckDuckGo/i.test(ua());
const insecure = () => typeof window !== 'undefined' && window.isSecureContext === false;

/** Looked up when needed, not at load: tests (and a fake mic) can stand in. */
export const browserRecogniser = () => (typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null);
/** Can this browser record, for the server to turn into words? */
export const canRecord = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);

/** This browser has no way of its own to turn speech into words. */
export function noSpeechMessage() {
  if (embedded()) return "This window can't use the microphone. Open the app in Chrome or Edge to talk to Jarvis.";
  if (insecure()) return 'The microphone only works on the secure site (the address starts with https). Open that one to talk to Jarvis.';
  if (iosOther()) return 'On an iPhone only Safari can hear you. Open Barbell in Safari to talk to Jarvis.';
  if (isIOS() && standalone()) return "The Home Screen app can't hear you: that's an iPhone limit. Open Barbell in Safari to talk to Jarvis.";
  if (isIOS()) return 'Turn on Dictation to talk to Jarvis: Settings, General, Keyboard, Enable Dictation. Then try again.';
  if (isBrave()) return "Brave blocks the speech service Jarvis listens with. Open Barbell in Chrome or Edge to talk, or type.";
  if (isAndroid()) return "This browser can't hear you. Open Barbell in Chrome to talk to Jarvis, or type.";
  return "This browser can't turn speech into words. Open Barbell in Chrome, Edge or Safari to talk, or type.";
}

/** The microphone was refused. */
export function blockedMessage(then = 'Then turn Jarvis mode on again.') {
  if (embedded() || insecure() || (isIOS() && (iosOther() || standalone()))) return noSpeechMessage();
  if (isIOS()) return `The microphone is blocked. Tap the button at the left of the address bar, then Website Settings, and allow Microphone. ${then}`;
  if (isAndroid()) return `The microphone is blocked. Tap the icon at the left of the address bar, then Permissions, and allow Microphone. ${then}`;
  return `The microphone is blocked for this site. Click the icon at the left of the address bar and allow Microphone. ${then}`;
}
