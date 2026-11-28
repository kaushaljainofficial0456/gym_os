# Publishing Barbell on Google Play

The app is `com.barbell.gymapp`. That ID is permanent once the first bundle
is uploaded. It targets Android 16 (API 36), which is what Play requires for new
apps from 31 August 2026. It contains no native libraries, so Play's 16 KB
page-size rule is already met.

The app opens the live website, so what Google reviews is the website as it
looks inside the app. The website changes on branch
`feat/play-store-compliance` must be live on production **before** you send
the app for review (see [Payments](#payments-why-barbell-plans-are-not-sold-in-the-app)).

## Order of work

| # | Step | Who |
| - | ---- | --- |
| 1 | Google Play developer account | You |
| 2 | Create the upload key | You (one command) |
| 3 | Deploy `feat/play-store-compliance` to production | You approve, then it is pushed |
| 4 | Build the release bundle (`.aab`) | `npm run aab:release` |
| 5 | Create the app in Play Console, fill in App content and the store listing | You (answers below) |
| 6 | Internal testing, then closed testing | You plus testers |
| 7 | Google sign-in and app links for the Play signing key | Code change after the first upload |
| 8 | Apply for production and roll out | You |

## 1. Developer account

Sign up at <https://play.google.com/console/signup>. There is a one-time US$25 fee, and Google
verifies your identity.

- **Personal account.** Google requires a closed test with **at least 12
  testers opted in for 14 days in a row** before you can apply for
  production. Plan around those two weeks.
- **Organization account.** Needs a D-U-N-S number for the business, but no
  12-tester rule. Use it if Barbell is a registered company. The developer
  name shown on the store then reads as the company.

## 2. Upload key (once, and keep it forever)

Run this in PowerShell. It asks for a password and your name and
organisation. Choose a strong password and save it in your password manager.

```powershell
New-Item -ItemType Directory -Force "$HOME\barbell-keys"; keytool -genkeypair -v -keystore "$HOME\barbell-keys\barbell-upload.jks" -alias barbell-upload -keyalg RSA -keysize 2048 -validity 10000
```

Then copy `mobile/keystore.properties.example` to `mobile/keystore.properties`
and fill in the path and the two passwords. That file and the `.jks` are
gitignored and must never be committed.

Back up `barbell-upload.jks` and its password outside this PC. Play App
Signing holds the real app-signing key, so a lost upload key can be reset
through Play support, but that takes days and blocks updates until then.

`bundleRelease` refuses to run without the key, so an unsigned bundle never
reaches Play.

## 4. Build the bundle

Requirements: Node 22+, JDK 21 and the Android SDK. On this PC that is
`ANDROID_HOME=%LOCALAPPDATA%\Android\Sdk`.

```powershell
cd mobile; npm ci; npm test; npm run aab:release
```

The output is `mobile/android/app/build/outputs/bundle/release/app-release.aab`.

Every upload needs a higher `versionCode` than the last one, even if the last
one was never released. Raise `versionCode` and `versionName` in
`android/app/build.gradle` before each upload. A new bundle is only needed
when something in `mobile/` changes, because website deploys reach the app by
themselves.

## 5. Play Console

**Create app.** App name *Barbell*, default language English (India), App,
Free. Accept the declarations. Keep **Play App Signing** on, which is the default.

### App content (Policy → App content)

| Section | Answer |
| --- | --- |
| Privacy policy | `https://www.barbell.co.in/privacy` |
| Delete account URL (asked in Data safety) | `https://www.barbell.co.in/account-deletion` |
| App access | *All or some functionality is restricted.* Add two reviewer logins you create yourself: a **member** account and a **gym owner** account whose gym is active. Use email sign-in, not Google. Never reuse a real person's password. |
| Ads | No, the app has no ads. |
| Content rating | Fill the IARC questionnaire honestly. Users can message each other, post in gym communities and share content, so answer **yes** to user interaction and user-generated content. There is no violence, gambling or mature content. |
| Target audience | 18 and over. The Privacy Policy says accounts are for adults. Choosing an under-13 age group would bring in the Families policy. |
| News app | No |
| Health apps | Declare the fitness features: activity and fitness tracking, nutrition and diet, sleep tracking, and connecting wearables (WHOOP, Oura). Barbell does not diagnose or treat, and does not use Health Connect. |
| Financial features | None. Members pay their gym through Razorpay checkout, which is ordinary checkout and not a financial service. Check this one yourself if gyms start lending or holding money for members. |
| Government app | No |
| Advertising ID | No. The app does not use it. |

### Data safety

These answers are drafted from the code. Re-check them if the app starts
collecting something new.

- **Collects data:** Yes. **Shares data with third parties:** No. Payment,
  AI and hosting providers process data on Barbell's behalf, which Play does not
  count as sharing, and a member's data reaching their own gym is the
  service they signed up for.
- **Encrypted in transit:** Yes (HTTPS only).
- **Users can request deletion:** Yes. Members can delete in the app, and
  everyone can use the account-deletion URL.

| Data type | Collected | Why | Optional? |
| --- | --- | --- | --- |
| Name, email address, user IDs | Yes | Account management, app functionality | Required |
| Phone number | Yes | Account management, gym communication | Optional |
| Health info: weight, body measurements, sleep | Yes | App functionality, personalisation | Optional |
| Fitness info: workouts, cardio, wearable data | Yes | App functionality, personalisation | Optional |
| Photos: profile and progress photos, meal photos | Yes | App functionality | Optional |
| Other in-app messages: chat and community posts | Yes | App functionality | Optional |
| Purchase history: gym and plan payments | Yes | App functionality, account management | Optional |
| App interactions (first-party analytics) | Yes | Analytics, app functionality | Required |

Card and UPI details are entered on Razorpay's checkout and never reach
Barbell's servers. The app has no third-party analytics, crash-reporting or
advertising SDKs, and it does not collect location or contacts.

### Store listing (Grow → Store presence → Main store listing)

**App name** (30 max): `Barbell: Gym & Fitness`

**Short description** (80 max):

> Workouts, meals and progress with your gym and coach, all in one app.

**Full description:**

> Barbell brings your gym, your coach and your training into one app.
>
> FOR MEMBERS
> • Log workouts set by set and see your personal records grow
> • Log meals in seconds, including by scanning a food's barcode
> • Track weight, body measurements, water and sleep
> • Keep progress photos next to your numbers
> • Follow the programme your trainer builds for you
> • Join your gym's community, events and challenges
> • Connect WHOOP or Oura to bring in your recovery and activity
> • Renew your gym membership and download receipts
>
> FOR TRAINERS
> • See every client's workouts, meals and progress in one place
> • Build programmes and nutrition plans and adjust them as clients progress
> • Message clients and spot who needs attention
>
> FOR GYM OWNERS
> • Run members, trainers, memberships and fees from your phone
> • Let members join by scanning your gym's QR code
> • Collect membership payments online, straight to your bank
> • Track attendance with your door or turnstile system
> • Put your gym's name, colours and logo on the app your members use
>
> Training on your own? Barbell works without a gym too.
>
> Barbell is a fitness and coaching tool. It does not give medical advice.

**Category:** Health & Fitness. **Contact email:** `skventures1111@gmail.com`.
**Website:** `https://www.barbell.co.in`.

**Graphics** (in `mobile/play-store/graphics/`):

- `icon-512.png`: app icon, 512 × 512
- `feature-graphic-1024x500.png`: feature graphic
- Phone screenshots: 2 to 8, taken on a real phone with demo data, no real
  member names or numbers. Play rejects images where the long side is more than
  twice the short side, and most phones shoot 20:9, so crop them to 9:16
  (1080 × 1920) before uploading.

## 6. Testing tracks

1. **Internal testing** (Test and release → Testing → Internal): upload the
   `.aab`, add your own Google account as a tester, install from the Play
   link, and work through the [on-device checklist](README.md#on-device-acceptance-checklist).
2. **Closed testing** (personal accounts): 12 or more testers who stay opted
   in for 14 continuous days. Gym staff and members are ideal testers. Then
   apply for production access from the Dashboard.
3. **Production:** create a release, start with a staged rollout (for example 20%),
   and widen it once there are no crash reports in Android vitals.

## 7. After the first upload: the Play signing key

Play re-signs the app with its own **app signing key**, so anything tied to
the signing certificate must also know Play's key. Find both keys under
**Test and release → App integrity → App signing**.

- **Google sign-in.** In Google Cloud project `64705102283`, go to
  Credentials → Create OAuth client → Android. Use package
  `com.barbell.gymapp` and the **app signing key's SHA-1**. Create a second
  one with the upload key's SHA-1 for local release builds. Until then,
  "Continue with Google" fails in the Play build. Email sign-in always works.
- **App links** (shared workouts, invites and password-reset links opening in
  the app): publish `frontend/public/.well-known/assetlinks.json` on
  production with `"package_name": "com.barbell.gymapp"` and the SHA-256 of
  the app signing key and the upload key. The copy on this branch still names
  the old `com.gymos.app` and is not on main. Until the file is live, those
  links open in the browser, which is harmless.

## Payments: why Barbell plans are not sold in the app

Google Play's Payments policy requires Google Play billing for digital
subscriptions and cloud business software bought inside an app. It also
forbids buttons or links inside the app that lead to another way to pay. Paying
a gym for a membership is a physical service, which Play says must **not**
use its billing.

So inside the app (user agent `GymOS-Android`) the screens that sell Barbell
itself show a short note with no link instead of prices and a Pay button.
Those screens are the owner's package (onboarding, upgrades, renewals and
add-ons), AI communication packs and the Independent client plan. Gym
membership payments are unchanged. Anything bought on the website works in the
app straight away. This lives in
`frontend/src/components/billing/appStore.jsx`.

If selling the Independent plan inside the app becomes worth it later, the
route is Google Play Billing for that plan: Play keeps 15% of subscriptions.
India also allows an alternative billing option alongside Play billing.

## Production domain

The app opens `https://www.barbell.co.in` (set in `capacitor.config.js`),
the address Vercel serves; `barbell.co.in` redirects to it. The app must use
the final address, because Capacitor opens a redirect to another host in the
phone's browser instead of the app. Its
link verification, the store listing and the Google sign-in origin all use
that address, so the domain must be serving Barbell before a bundle is built
or sent for review. `gym-os-nikhaar-fashions-connect.vercel.app` keeps
working as a second address: the admin console proxies its API calls there,
and older test APKs still open it.
