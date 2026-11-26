/**
 * BARBELL'S OWN PLANS ARE NOT SOLD INSIDE THE ANDROID APP.
 *
 * The Barbell Android app (mobile/, a WebView around this site that adds
 * "GymOS-Android" to its user agent) is distributed on Google Play. Play's
 * Payments policy says digital subscriptions and cloud business software
 * bought inside an app must go through Google Play's billing system, and it
 * forbids buttons or links inside the app that lead to another way to pay.
 * Paying a gym for a membership is a physical service, which Play says must
 * NOT go through its billing, so those payments stay exactly as they are.
 *
 * So, inside the app only, the screens that sell Barbell itself (the gym
 * owner's package, the AI communication packs, the Independent client plan)
 * show this note in place of prices and a Pay button. The app stays
 * "consumption-only" for those: anything bought on the website works in the
 * app straight away. The note deliberately has no link or address in it.
 * In any browser, nothing changes.
 */
import { Card } from '../UI.jsx';

export function inAndroidApp(ua = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  return /GymOS-Android/.test(ua || '');
}

/** False inside the Barbell Android app, true in every browser. */
export const sellsBarbellHere = !inAndroidApp();

export function AppPurchaseNotice({ what = 'Plans', className = '' }) {
  return (
    <Card className={`p-4 ${className}`}>
      <p className="text-[14px] font-semibold" style={{ color: 'var(--ink)' }}>
        {what} can't be bought in the Android app
      </p>
      <p className="t-sub mt-1">
        You can choose or change it on the Barbell website. Anything you buy there shows up here straight away.
      </p>
    </Card>
  );
}
