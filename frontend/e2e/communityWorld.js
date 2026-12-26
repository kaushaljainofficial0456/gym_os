/**
 * Other people for the Community specs. The seed gives the gym its members
 * but nobody has joined its community, so these sign in over the API and do
 * what a person would: join, finish today's workout, plan, ask for a duel.
 *
 * Nothing here touches client1, whose home, workout and progress pages other
 * specs compare against the seed, or client2, who is left un-onboarded.
 * Every step is safe to repeat, so any spec can call it, in any order.
 */
import { request } from '@playwright/test';
import { PASSWORD, markFirstRunSeen } from './fixtures.js';

export const PEOPLE = { neha: 4, vikram: 5, sneha: 6, arjun: 7, kavya: 8 };
export const GROUP = 'Koramangala Early Morning Strength Club';
const emailOf = (who) => `client${PEOPLE[who]}@ironforge.in`;
/** The seeded gym is in India, wherever this runs. */
export const dayAt = (n) => new Date(Date.now() + 5.5 * 3600e3 + n * 864e5).toISOString().slice(0, 10);

async function signIn(context, who) {
  const r = await context.post('/api/auth/login', { data: { email: emailOf(who), password: PASSWORD } });
  if (!r.ok()) throw new Error(`${who} could not sign in: ${r.status()}`);
  const { user } = await r.json();
  const { requiredVersion } = await (await context.get('/api/auth/terms/status')).json();
  await context.post('/api/auth/terms/accept', { data: { version: requiredVersion } });
  await context.put('/api/me/profile', { data: { onboarding_completed: true } });
  return user;
}

/** A member who is not in the browser, as a function:
 *  `neha('POST', '/community/cheers', {…})`. */
export async function member(baseURL, who) {
  const context = await request.newContext({ baseURL });
  await signIn(context, who);
  const call = async (method, path, data) => {
    const r = await context.fetch(`/api${path}`, { method, ...(data === undefined ? {} : { data }) });
    const text = await r.text();
    if (!r.ok()) throw new Error(`${who} ${method} ${path}: ${r.status()} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  call.close = () => context.dispose();
  return call;
}

/** Signs the page's own browser in as one of these people, past the terms,
 *  the profile wizard and the tour, which have specs of their own. */
export async function browseAs(page, who) {
  const user = await signIn(page.request, who);
  await page.addInitScript(markFirstRunSeen);
  await page.addInitScript((u) => {
    localStorage.setItem('pos_user', JSON.stringify(u));
    localStorage.setItem('sk-os-app-tour-done', JSON.stringify({ [String(u.id)]: true }));
  }, user);
}

/** Finishes what is set for today, or starts something first on a day with
 *  nothing set, which is how the seeded week falls for some people. */
export async function finishTodaysWorkout(me) {
  let { workout } = await me('GET', '/tracking/me/today');
  if (workout?.status === 'completed') return;
  if (!workout) {
    const { exercises } = await me('GET', '/workouts/exercises');
    await me('POST', '/me/workouts', { name: 'Full body', exercises: exercises.slice(0, 3).map((e) => ({ exercise_id: e.id, sets: 3, reps: 8 })) });
    ({ workout } = await me('GET', '/tracking/me/today'));
  }
  await me('POST', `/workouts/${workout.id}/complete`, {
    logs: workout.exercises.map((e) => ({ exercise_id: e.id, sets: [1, 2, 3].map((n) => ({ set_number: n, actual_reps: 8, actual_weight: 40, completed: true })) })),
    duration_seconds: 2700,
  });
}

/** People in the gym's community; Neha and Vikram have trained today. */
export async function fillGym(baseURL, names = ['neha', 'vikram']) {
  const people = Object.fromEntries(await Promise.all(names.map(async (n) => [n, await member(baseURL, n)])));
  for (const n of names) await people[n]('PUT', '/community/membership', { enabled: true });
  for (const n of names.filter((x) => x !== 'sneha')) await finishTodaysWorkout(people[n]);
  return { ...people, close: () => Promise.all(names.map((n) => people[n].close())) };
}

export const idIn = async (me, base = '/community') => {
  const d = await me('GET', `${base}/overview?period=week`);
  return d.community?.you.clientId || d.you;
};

/** Arjun, with something in every part of the page: the gym's community and
 *  a group of four. Returns the group's id. */
export async function fillEverything(baseURL) {
  const w = await fillGym(baseURL, ['neha', 'vikram', 'sneha', 'arjun']);
  const { neha, vikram, sneha, arjun } = w;
  const [you, nehaId, vikramId] = [await idIn(arjun), await idIn(neha), await idIn(vikram)];

  let group = (await arjun('GET', '/communities')).communities.find((c) => c.name === GROUP)?.id;
  if (!group) {
    group = (await arjun('POST', '/communities', { name: GROUP, description: 'We meet at five every morning, lift heavy things, and tell each other the truth about squat depth and sleep.', theme: 'ocean' })).id;
    const { code } = await arjun('POST', `/communities/${group}/codes`, { max_uses: 25 });
    for (const m of [neha, vikram, sneha]) await m('POST', '/communities/join', { code });
    await arjun('POST', `/communities/${group}/challenges`, { name: 'Twelve sessions in three weeks, no excuses', metric: 'workouts', goal: 12, scope: 'member', start_date: dayAt(0), end_date: dayAt(20) });
  }
  for (const base of ['/community', `/communities/${group}`]) {
    const now = await arjun('GET', `${base}/together`);
    if (!now.plans.some((p) => /^Heavy squats/.test(p.title))) {
      const p = await neha('POST', `${base}/plans`, { title: 'Heavy squats and accessories, all levels', day: dayAt(1), time: '06:00', place: 'Ironforge Indiranagar, main floor' });
      await vikram('POST', `${base}/plans/${p.id}/going`, { on: true });
    }
    if (!now.duels.some((d) => d.yours)) {
      const d = await arjun('POST', `${base}/duels`, { client_id: nehaId, metric: 'volume', days: 7 });
      await neha('POST', `${base}/duels/${d.id}/answer`, { accept: true });
      await vikram('POST', `${base}/duels`, { client_id: you, metric: 'workouts', days: 14 });
    }
    await neha('POST', `${base}/cheers`, { client_ids: [you, vikramId], on: true });
    const [done] = (await neha('GET', `${base}/shareable-workouts`)).workouts;
    if (done && !done.sharedHere) await neha('POST', `${base}/shares`, { workout_id: done.id, ...(base === '/community' ? { visibility: 'everyone' } : { include_workout: true, include_prs: true }) });
  }
  await w.close();
  return group;
}
