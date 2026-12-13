// Workout templates by voice: "make a template, name it Legs C, and add
// front squat, hip abduction, leg press and leg extension". Asked for in the
// owner's own session (2026-12-13) and answered with "I didn't catch an
// action". The template is made through POST /workouts/templates -- the
// route the Workout builder uses -- so it is the same template, with the
// same checks, as one made on that page.
import { ActionError } from '../errors.js';
import { nameList, plural } from '../text.js';
import { get, send } from './_util.js';
import { matchExercises, indexLibrary } from '../exercises.js';

const TYPES = [[/\bleg|lower\b/i, 'legs'], [/\bpush\b/i, 'push'], [/\bpull\b/i, 'pull'], [/\bback\b/i, 'back'], [/\b(?:core|abs?)\b/i, 'core'], [/\bfull\b/i, 'full'], [/\bupper\b/i, 'upper'], [/\bchest\b/i, 'chest'], [/\barms?\b/i, 'arms'], [/\bshoulders?\b/i, 'shoulders']];
const typeOf = (name) => (TYPES.find(([re]) => re.test(name)) || [])[1] || 'custom';
const tidyName = (s) => String(s || '').trim().replace(/^["“']+|["”'.!?]+$/g, '').replace(/\s+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()).slice(0, 100);

async function library(ctx) {
  const body = await get(ctx, '/workouts/exercises');
  // the library's own aliases ("squats" is the Back Squat, "rdl" Romanian
  // Deadlift): reference data shared by every gym, read as it is
  let aliases = [];
  try { aliases = await ctx.db.q('SELECT exercise_id, alias FROM exercise_aliases'); } catch { /* names alone */ }
  return indexLibrary(body.exercises || [], aliases);
}

export default [
  {
    id: 'workouts.create_template',
    module: 'workouts',
    title: 'Make a workout template',
    description: 'Make a workout template with a name and a list of exercises from the exercise library (3 sets of 10 each unless the owner says otherwise).',
    risk: 'L2',
    confirm: true,
    // the route itself lets only the owner and trainers in; a manager gets its 403
    permissions: [],
    routes: ['GET /workouts/exercises', 'POST /workouts/templates', 'DELETE /workouts/templates/:id'],
    nav: 'workouts',
    output: 'done',
    slots: {
      name: { type: 'text', required: true, ask: 'What should the template be called?' },
      exercises: { type: 'text', required: true, ask: 'Which exercises should it have?' },
      sets: { type: 'int' },
      reps: { type: 'text' },
    },
    examples: ['make a workout template called Legs C with front squat, hip abduction, leg press and leg extension', 'create a push day template with bench press, shoulder press and dips'],
    describe: (p) => `Make the workout template ${p.name || ''}`.trim(),
    async prepare(ctx, p) {
      const name = tidyName(p.name);
      if (!name) return { ask: { slot: 'name', question: 'What should the workout template be called?' } };
      if (!String(p.exercises || '').trim()) return { ask: { slot: 'exercises', question: `Which exercises should ${name} have? Say them one after another, like "front squat, leg press and leg extension".` } };
      const found = matchExercises(p.exercises, await library(ctx));
      if (!found.length) return { ask: { slot: 'exercises', question: `I didn't catch any exercises. Which ones should ${name} have?` } };
      const existing = (await get(ctx, '/workouts/templates')).templates || [];
      if (existing.some((t) => String(t.name).trim().toLowerCase() === name.toLowerCase())) throw new ActionError(`There is already a template called ${name}. Say a different name, or change that one in Workouts.`, { status: 409, code: 'template_exists' });
      const sets = Math.min(20, Math.max(1, Number(p.sets) || 3));
      const reps = String(p.reps || '10').slice(0, 20);
      p.name = name;
      p.list = found.map((x) => ({ exercise_id: x.id || undefined, name: x.name, matched: x.matched, ambiguous: !!x.ambiguous }));
      p.setsReps = { sets, reps };
      const loose = found.filter((x) => !x.matched);
      return {
        preview: {
          title: `Make the workout template ${name}`,
          say: `Make the workout template ${name} with ${nameList(found.map((x) => x.name), 6)}`,
          lines: [
            ['Name', name],
            ['Exercises', found.map((x, i) => `${i + 1}. ${x.name}`).join('\n')],
            ['Each', `${plural(sets, 'set')} of ${reps} -- change them in Workouts`],
          ],
          warnings: loose.length ? [`${nameList(loose.map((x) => x.name), 4)} ${loose.length > 1 ? "aren't" : "isn't"} one exercise in the library${loose.some((x) => x.ambiguous) ? ' (it could be one of several)' : ''}, so ${loose.length > 1 ? "they're" : "it's"} added by name, without the library's demo.`] : [],
        },
      };
    },
    async run(ctx, p) {
      const { sets, reps } = p.setsReps || { sets: 3, reps: '10' };
      const out = await send(ctx, 'POST', '/workouts/templates', {
        name: p.name,
        type: typeOf(p.name),
        exercises: p.list.map((x) => ({ ...(x.exercise_id ? { exercise_id: x.exercise_id } : {}), name: x.name, sets, reps, weight: 'BW', rest_sec: 90 })),
      }, 'The template could not be made.');
      p.templateId = out.id;
      return out;
    },
    async verify(ctx, p, r) {
      const t = ((await get(ctx, '/workouts/templates')).templates || []).find((x) => x.id === r.id);
      return { ok: !!t && (t.exercises || []).length === p.list.length };
    },
    undo: {
      label: 'Delete it',
      keep: ['templateId', 'name'],
      async run(ctx, p) {
        if (!p.templateId) throw new ActionError('That template cannot be found to delete.', { status: 409, code: 'undo_unavailable' });
        await send(ctx, 'DELETE', `/workouts/templates/${encodeURIComponent(p.templateId)}`, undefined, 'The template could not be deleted.');
        return `The ${p.name} template is deleted.`;
      },
    },
    summarize(ctx, p) {
      const names = p.list.map((x) => x.name);
      return {
        text: `Made the workout template ${p.name} with ${nameList(names, 6)}.`,
        display: { type: 'done', items: [['Template', p.name], ['Exercises', String(names.length)], ['Each', `${plural(p.setsReps?.sets || 3, 'set')} of ${p.setsReps?.reps || '10'}`]] },
        navigate: { page: 'workouts', params: {} },
      };
    },
  },
];
