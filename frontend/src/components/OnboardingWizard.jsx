/**
 * OnboardingWizard — the first two minutes of SK OS.
 *
 * WHAT THIS REDESIGN CHANGES, and why each one was actually a problem:
 *
 *  - IT OPENED COLD. The first thing a brand-new user saw was "What's
 *    your name?" with no indication of what this is, how long it takes,
 *    or what they get for answering. A welcome step now frames it, and
 *    says plainly that the numbers are used to compute their targets.
 *
 *  - THE DEAD SPACE. The content area was pinned to min-h-[280px], so the
 *    single-field Name step rendered one input floating in a tall empty
 *    box with the button stranded at the bottom. The area now sizes to
 *    its content with a much smaller floor, and the frame is a flex
 *    column so short steps look composed rather than unfinished.
 *
 *  - DOUBLED PROGRESS. A bar-per-step AND a "Step 3 of 7 · Height" line
 *    said the same thing twice. One treatment now: the bar carries
 *    position, the label names the step.
 *
 *  - INCONSISTENT STEPS. Name/Sex/Goal/Experience asked a question and
 *    explained why; Height/Weight/Age shouted an uppercase noun instead.
 *    Every step now uses the same header: the question, then one honest
 *    line about why it is being asked.
 *
 *  - NO KEYBOARD. Typing a name and pressing Enter did nothing. Enter now
 *    advances whenever the step is satisfied.
 *
 *  - NO CONFIRMATION. It committed straight from the last question. A
 *    review step now shows everything captured, with each answer tappable
 *    to jump back and change it.
 *
 *  - A FLOATING CARD ON A PHONE. On a phone the wizard was a card that
 *    resized itself to every step, so Continue sat at a different height
 *    on each screen and the card jumped about between steps. Below the
 *    `sm` breakpoint it now fills the screen, with Back/Continue pinned
 *    to the bottom (clear of the home indicator); from `sm` up it is the
 *    same centred card as before.
 *
 *  - SMALL PRINT. Descriptions at 11px, the "why" line at 12px and a 12px
 *    label on the sex buttons were hard to read on a phone. Raised to the
 *    sizes the owner setup uses, and sex now uses the same full-width
 *    rows as goal and experience instead of three tiles with the check
 *    floating above the word.
 *
 * The data contract is untouched: same seven fields, same single
 * PUT /me/profile. Nothing here computes a target or a calorie figure --
 * that is the backend's job, and guessing one on this screen just to look
 * clever would be a second source of truth for the number the whole app
 * is built on.
 */
import { useState, useMemo, useRef, useEffect } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { useTheme } from '../themeContext.jsx';
import { api } from '../api.js';
import ScrollWheel from './ScrollWheel.jsx';
import HeightSelector from './HeightSelector.jsx';
import WeightSelector from './WeightSelector.jsx';
import { formatWeight, formatLength, formatHeight } from '../units.js';
import Icon from './Icon.jsx';
import { useDialog } from './UI.jsx';
import BrandMark from './brand/BrandMark.jsx';

// The sign-in screens' serif, so the last step before the home screen
// speaks in the same voice as the first.
const SERIF = "'Sentient', Georgia, serif";

const stepVariants = {
  enter: (dir) => ({ x: dir >= 0 ? 22 : -22, opacity: 0 }),
  center: { x: 0, opacity: 1 },
};

const T = {
  dark: {
    bg: 'var(--bg)', surface: 'rgba(255,255,255,0.03)', glass: 'rgba(255,255,255,0.04)',
    border: 'var(--line)', ink: 'var(--ink)', mute: 'var(--mute)', faint: 'var(--faint)',
    accent: 'var(--ink)', accentDim: 'rgb(var(--tint-rgb) / .07)', danger: 'rgb(var(--bad-rgb))',
  },
  light: {
    bg: 'var(--bg)', surface: 'var(--panel)', glass: 'var(--panel)',
    border: 'var(--line)', ink: 'var(--ink)', mute: 'var(--mute)', faint: 'var(--faint)',
    accent: 'var(--ink)', accentDim: 'rgb(var(--tint-rgb) / .07)', danger: 'rgb(var(--bad-rgb))',
  },
};

const GOALS = [
  { id: 'FAT_LOSS', label: 'Fat Loss', icon: 'trending', desc: 'Reduce body fat while keeping muscle' },
  { id: 'MUSCLE_GAIN', label: 'Muscle Gain', icon: 'strength', desc: 'Build lean muscle mass' },
  { id: 'RECOMP', label: 'Recomposition', icon: 'numbers', desc: 'Lose fat and gain muscle together' },
  { id: 'STRENGTH', label: 'Strength', icon: 'target', desc: 'Increase maximal strength' },
  { id: 'GENERAL', label: 'General Fitness', icon: 'chart', desc: 'Overall health and wellness' },
];

const ACTIVITY = [
  { id: 'BEGINNER', label: 'Beginner', desc: 'New to training, or under 6 months' },
  { id: 'INTERMEDIATE', label: 'Intermediate', desc: '6-24 months training consistently' },
  { id: 'ADVANCED', label: 'Advanced', desc: '2+ years of serious training' },
];

/* ════════════ shared step chrome ════════════ */

/** One header shape for every step: the question, then why it is asked.
 *  "Why" is never a sales line -- it says what the number is used for,
 *  because being asked for your weight deserves a real answer. */
function StepHead({ title, why, t }) {
  return (
    <div className="mb-5">
      <h2 className="leading-tight" style={{ fontFamily: SERIF, fontWeight: 400, fontSize: 27, letterSpacing: '-.02em', color: t.ink }}>
        {title}
      </h2>
      {why && (
        <p className="text-[13.5px] mt-2 leading-relaxed" style={{ color: t.mute }}>{why}</p>
      )}
    </div>
  );
}

/** Selection tile. Carries a check mark as well as colour, so the choice
 *  is not communicated by hue alone. */
function Choice({ selected, onClick, children, t, className = '' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={`w-full text-left rounded-2xl transition-all active:scale-[.98] ${className}`}
      style={{
        minHeight: 56,
        background: selected ? t.accentDim : t.glass,
        border: `1.5px solid ${selected ? t.accent : t.border}`,
        color: t.ink,
      }}
    >
      {children}
    </button>
  );
}

function Check({ on, t }) {
  return (
    <span
      aria-hidden="true"
      className="shrink-0 grid place-items-center rounded-full"
      style={{
        width: 20, height: 20,
        border: `1.5px solid ${on ? t.accent : t.border}`,
        background: on ? t.accent : 'transparent',
      }}
    >
      {on && (
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--bg)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 6L9 17l-5-5" />
        </svg>
      )}
    </span>
  );
}

/* ════════════ steps ════════════ */

function StepWelcome({ t, name }) {
  return (
    <div className="text-center py-2">
      <BrandMark animate className="mx-auto mb-5" style={{ width: 64, height: 64, color: t.ink }} />
      <h2 className="leading-tight" style={{ fontFamily: SERIF, fontWeight: 400, fontSize: 32, letterSpacing: '-.02em', color: t.ink }}>
        {name ? `Welcome, ${name.split(' ')[0]}` : 'Welcome to Barbell'}
      </h2>
      {/* The count comes from the steps themselves: this said "Six"
          while there were seven questions. */}
      <p className="text-[14.5px] mt-3 leading-relaxed" style={{ color: t.mute }}>
        {COUNT_WORDS[QUESTION_COUNT] || QUESTION_COUNT} quick questions so your training and nutrition targets are built
        around you rather than an average. It takes about a minute.
      </p>
      <ul className="mt-6 text-left" style={{ borderTop: `1px solid ${t.border}` }}>
        {[
          ['Calorie and macro targets', 'calculated from your own body and goal'],
          ['A plan that fits your level', 'not a generic beginner template'],
          ['Progress measured against you', 'your starting point, not someone else’s'],
        ].map(([h, s]) => (
          <li key={h} className="py-3" style={{ borderBottom: `1px solid ${t.border}` }}>
            <span className="block text-[15px] font-semibold" style={{ color: t.ink }}>{h}</span>
            <span className="block text-[13px] mt-0.5" style={{ color: t.mute }}>{s}</span>
          </li>
        ))}
      </ul>
      <p className="text-[12.5px] mt-5" style={{ color: t.mute }}>
        You can change any of this later in your profile.
      </p>
    </div>
  );
}

function StepName({ form, setForm, t }) {
  return (
    <div>
      <StepHead t={t} title="What should we call you?" why="Used across the app and shown to your coach." />
      <input
        className="w-full px-4 rounded-2xl font-grotesk outline-none transition-colors"
        style={{
          minHeight: 52, fontSize: 16,
          background: t.glass, border: `1.5px solid ${t.border}`, color: t.ink,
        }}
        placeholder="Your full name"
        value={form.name}
        onChange={(e) => setForm({ ...form, name: e.target.value })}
        autoFocus
        autoComplete="name"
        aria-label="Your full name"
      />
    </div>
  );
}

function StepSex({ form, setForm, t }) {
  const options = [{ id: 'MALE', label: 'Male' }, { id: 'FEMALE', label: 'Female' }, { id: 'OTHER', label: 'Other' }];
  return (
    <div>
      <StepHead
        t={t}
        title="What's your sex?"
        why="Energy expenditure formulas differ, so this changes your calorie target."
      />
      <div className="space-y-2">
        {options.map((o) => (
          <Choice key={o.id} t={t} selected={form.sex === o.id} onClick={() => setForm({ ...form, sex: o.id })}>
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 font-grotesk text-[15px] font-semibold">{o.label}</span>
              <Check on={form.sex === o.id} t={t} />
            </div>
          </Choice>
        ))}
      </div>
    </div>
  );
}

function StepHeight({ form, setForm, t }) {
  return (
    <div>
      <StepHead t={t} title="How tall are you?" why="Part of the body-composition baseline your targets start from." />
      <div className="flex justify-center">
        <HeightSelector value={form.height} onChange={(v) => setForm({ ...form, height: v })} t={t}
          unit={form.heightUnit} onUnitChange={(uu) => setForm({ ...form, heightUnit: uu })} />
      </div>
    </div>
  );
}

function StepWeight({ form, setForm, t }) {
  return (
    <div>
      <StepHead t={t} title="What do you weigh?" why="Your starting point. Log it again whenever you like — nothing here is fixed." />
      <div className="flex justify-center">
        <WeightSelector value={form.weight} onChange={(v) => setForm({ ...form, weight: v })} t={t}
          unit={form.weightUnit} onUnitChange={(uu) => setForm({ ...form, weightUnit: uu })} />
      </div>
    </div>
  );
}

function StepAge({ form, setForm, t }) {
  return (
    <div>
      <StepHead t={t} title="How old are you?" why="Metabolic rate shifts with age, so it affects your daily target." />
      <div className="flex flex-col items-center">
        <ScrollWheel
          value={Number(form.age) || 25}
          onChange={(v) => setForm({ ...form, age: v })}
          min={10}
          max={120}
          label="Your age in years"
          style={{ background: 'transparent' }}
        />
        <div className="font-grotesk text-[11px] uppercase tracking-[.14em] mt-1" style={{ color: t.faint }}>
          years
        </div>
      </div>
    </div>
  );
}

function StepGoal({ form, setForm, t }) {
  return (
    <div>
      <StepHead t={t} title="What are you training for?" why="Sets the direction of your calorie target and your programme." />
      <div className="space-y-2">
        {GOALS.map((g) => (
          <Choice key={g.id} t={t} selected={form.goal === g.id} onClick={() => setForm({ ...form, goal: g.id })}>
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="shrink-0" style={{ color: t.accent }}><Icon name={g.icon} size={20} /></span>
              <span className="min-w-0 flex-1">
                <span className="block font-grotesk text-[15px] font-semibold">{g.label}</span>
                <span className="block text-[12.5px] mt-0.5" style={{ color: t.mute }}>{g.desc}</span>
              </span>
              <Check on={form.goal === g.id} t={t} />
            </div>
          </Choice>
        ))}
      </div>
    </div>
  );
}

function StepActivity({ form, setForm, t }) {
  return (
    <div>
      <StepHead t={t} title="How much training have you done?" why="Sets your starting volume so week one is neither trivial nor punishing." />
      <div className="space-y-2">
        {ACTIVITY.map((a) => (
          <Choice key={a.id} t={t} selected={form.experience === a.id} onClick={() => setForm({ ...form, experience: a.id })}>
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-grotesk text-[15px] font-semibold">{a.label}</span>
                <span className="block text-[12.5px] mt-0.5" style={{ color: t.mute }}>{a.desc}</span>
              </span>
              <Check on={form.experience === a.id} t={t} />
            </div>
          </Choice>
        ))}
      </div>
    </div>
  );
}

/** Review. Every row jumps back to its own step, so correcting a typo
 *  does not mean restarting. Deliberately shows only what was entered --
 *  it does NOT preview a calorie target, because this screen has no
 *  business computing the number the backend owns. */
function StepReview({ form, t, goTo }) {
  const goal = GOALS.find((g) => g.id === form.goal);
  const exp = ACTIVITY.find((a) => a.id === form.experience);
  const sexLabel = { MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' }[form.sex] || '—';
  const rows = [
    ['Name', form.name, 1],
    ['Sex', sexLabel, 2],
    // The review must echo the unit the person actually picked on the
    // wheel. Printing "70 kg" back to someone who chose pounds is the
    // same mixed-unit confusion, just one screen later.
    ['Height', form.heightUnit === 'cm' ? formatLength(form.height, 'metric') : formatHeight(form.height, 'imperial'), 3],
    ['Weight', formatWeight(form.weight, form.weightUnit === 'lb' ? 'imperial' : 'metric', { decimals: 0 }), 4],
    ['Age', `${form.age}`, 5],
    ['Goal', goal?.label || '—', 6],
    ['Experience', exp?.label || '—', 7],
  ];
  return (
    <div>
      <StepHead t={t} title="Does this look right?" why="Tap anything to change it. You can also edit all of it later in your profile." />
      <div className="rounded-2xl overflow-hidden" style={{ border: `1px solid ${t.border}` }}>
        {rows.map(([label, val, stepIdx], i) => (
          <button
            key={label}
            type="button"
            onClick={() => goTo(stepIdx)}
            className="w-full flex items-center justify-between gap-3 px-4 text-left transition-colors"
            style={{
              minHeight: 50,
              background: t.glass,
              borderTop: i === 0 ? 'none' : `1px solid ${t.border}`,
            }}
          >
            <span className="text-[13px]" style={{ color: t.mute }}>{label}</span>
            <span className="text-[14px] font-semibold truncate" style={{ color: t.ink }}>{val}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ════════════ wizard ════════════ */

const STEPS = ['Welcome', 'Name', 'Sex', 'Height', 'Weight', 'Age', 'Goal', 'Experience', 'Review'];
// Welcome and Review are not questions.
const QUESTION_COUNT = STEPS.length - 2;
const COUNT_WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];

export default function OnboardingWizard({ open, onComplete, initialName = '' }) {
  // `resolved` (never the raw choice): 'system' is now a storable
  // value, and every comparison below is against light/dark.
  const { resolved: theme } = useTheme();
  const t = T[theme] || T.dark;
  const [step, setStep] = useState(0);
  const direction = useRef(1);
  const reduceMotion = useReducedMotion();
  const [form, setForm] = useState({
    name: initialName || '',
    sex: '',
    height: 170,
    weight: 70,
    age: 25,
    goal: '',
    experience: 'INTERMEDIATE',
    /* The wheels' display unit. Storage stays cm/kg; this is only which
       unit the person is reading -- and it becomes their saved
       preference below, so the app opens in the unit they signed up in
       rather than making them find the setting. */
    heightUnit: 'ft_in',
    weightUnit: 'kg',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // The scrolling middle of the panel. A new step starts at its top: the
  // goal list scrolls on a short phone, and the next step used to open
  // part-way down because the old scroll position carried over.
  const bodyRef = useRef(null);
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [step]);

  const canNext = useMemo(() => {
    switch (step) {
      case 0: return true;                       // welcome
      case 1: return form.name.trim().length >= 2;
      case 2: return !!form.sex;
      case 3: return Number(form.height) >= 100 && Number(form.height) <= 250;
      case 4: return Number(form.weight) >= 20 && Number(form.weight) <= 400;
      case 5: return Number(form.age) >= 10 && Number(form.age) <= 120;
      case 6: return !!form.goal;
      case 7: return !!form.experience;
      case 8: return true;                       // review
      default: return false;
    }
  }, [step, form]);

  const goTo = (i) => { direction.current = i > step ? 1 : -1; setStep(i); setError(''); };
  const handleBack = () => { if (step > 0) goTo(step - 1); };

  const handleNext = () => {
    if (!canNext) return;
    if (step < STEPS.length - 1) goTo(step + 1);
    else handleSubmit();
  };

  const handleSubmit = async () => {
    setSaving(true);
    setError('');
    try {
      await api('/me/profile', {
        method: 'PUT',
        body: JSON.stringify({
          name: form.name.trim(),
          sex: form.sex,
          height_cm: Number(form.height),
          current_weight: Number(form.weight),
          age: Number(form.age),
          goal: form.goal,
          experience: form.experience,
          unit_system: form.weightUnit === 'lb' ? 'imperial' : 'metric',
          onboarding_completed: true,
        }),
      });
      onComplete();
    } catch (e) {
      setError(e.message || 'Could not save your profile');
    }
    setSaving(false);
  };

  /* Enter advances. Typing a name and pressing Enter previously did
     nothing at all, which is the single most common way to move through
     a form. Ignored on the wheels, where Enter has no meaning and the
     arrow keys do the work. */
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Enter') return;
      if (e.target?.getAttribute?.('role') === 'listbox') return;
      if (canNext && !saving) { e.preventDefault(); handleNext(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, canNext, saving, step]);

  // Focus moves in, stays in, and comes back -- but Escape does not dismiss
  // it (onClose null): setting up the profile is the one step a new client
  // cannot skip.
  const panelRef = useDialog(open, null);

  if (!open) return null;

  const isWelcome = step === 0;
  const isReview = step === STEPS.length - 1;
  // The welcome screen is not a question, so it is not counted in the
  // progress the user is asked to get through.
  const questionIndex = Math.max(0, step - 1);
  const questionCount = QUESTION_COUNT;

  return (
    <div
      className="fixed inset-0 z-50 flex sm:items-center sm:justify-center sm:p-4 anim-fadeIn"
      style={{ background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(14px)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Set up your profile"
    >
      <div
        ref={panelRef}
        // Phone: the whole screen, so Back/Continue stay in one place at
        // the bottom whatever the step. sm and up: the centred card.
        className="w-full sm:max-w-md sm:max-h-[min(92vh,760px)] sm:rounded-3xl sm:border overflow-hidden anim-scaleIn flex flex-col"
        style={{
          background: t.bg,
          borderColor: t.border,
          boxShadow: '0 25px 60px rgba(0,0,0,0.5)',
          paddingTop: 'env(safe-area-inset-top)',
        }}
      >
        {/* One progress treatment, not two. Hidden on the welcome screen,
            which is not something to get through. */}
        {!isWelcome && (
          <div className="px-6 pt-6 sm:pt-5 shrink-0">
            <div className="flex items-center gap-1" aria-hidden="true">
              {Array.from({ length: questionCount }).map((_, i) => (
                <div
                  key={i}
                  className="flex-1 rounded-full transition-all duration-500"
                  style={{ height: 2, background: i <= questionIndex ? t.accent : t.border }}
                />
              ))}
            </div>
            <div
              className="font-grotesk text-[11px] uppercase tracking-[.14em] font-semibold mt-3"
              style={{ color: t.faint }}
            >
              {isReview ? 'Review' : `${questionIndex + 1} of ${questionCount} · ${STEPS[step]}`}
            </div>
          </div>
        )}

        {/* Sizes to its content. The old fixed 280px floor is what left
            the one-field steps looking half-empty. */}
        <div ref={bodyRef} className="px-6 pt-5 pb-5 overflow-y-auto flex-1 flex flex-col" style={{ minHeight: 180 }}>
          {/* ENTER-ONLY, keyed on the step. This was AnimatePresence
              mode="wait", which holds the next step back until the previous
              one finishes animating out. Get started followed by a quick
              Continue changed the step twice inside that 260ms exit, and
              the wizard was left showing the name question under a
              "2 of 7 · Sex" label with Continue disabled -- stuck on the
              first screen a new client sees. With no exit to wait on, what
              is on screen is always the current step. Reduced motion skips
              the slide entirely. */}
            <motion.div
              key={step}
              // The welcome sits in the middle of a phone screen rather
              // than at the top with a gap above the button. my-auto, not
              // justify-center, so a tall step still scrolls from its top.
              className={isWelcome ? 'my-auto' : undefined}
              custom={direction.current}
              variants={stepVariants}
              initial={reduceMotion ? false : 'enter'}
              animate="center"
              transition={{ duration: 0.26, ease: [0.22, 0.8, 0.3, 1] }}
            >
              {step === 0 && <StepWelcome t={t} name={form.name} />}
              {step === 1 && <StepName form={form} setForm={setForm} t={t} />}
              {step === 2 && <StepSex form={form} setForm={setForm} t={t} />}
              {step === 3 && <StepHeight form={form} setForm={setForm} t={t} />}
              {step === 4 && <StepWeight form={form} setForm={setForm} t={t} />}
              {step === 5 && <StepAge form={form} setForm={setForm} t={t} />}
              {step === 6 && <StepGoal form={form} setForm={setForm} t={t} />}
              {step === 7 && <StepActivity form={form} setForm={setForm} t={t} />}
              {step === 8 && <StepReview form={form} t={t} goTo={goTo} />}
            </motion.div>
        </div>

        {error && (
          <div className="px-6 pb-2 shrink-0">
            <div
              className="text-[13px] font-grotesk px-3 py-2.5 rounded-xl"
              role="alert"
              // Was `${t.danger}12` -- t.danger is an rgb(var(...)) string,
              // so that made "rgb(var(--bad-rgb))12", which browsers drop:
              // the error showed with no box at all.
              style={{ background: 'rgb(var(--bad-rgb) / .08)', border: '1px solid rgb(var(--bad-rgb) / .3)', color: t.danger }}
            >
              {error}
            </div>
          </div>
        )}

        <div className="px-6 pt-1 flex gap-2.5 shrink-0" style={{ paddingBottom: 'max(24px, env(safe-area-inset-bottom))' }}>
          {step > 0 && (
            <button
              type="button"
              onClick={handleBack}
              className="px-5 rounded-xl font-grotesk text-[14px] font-semibold transition-all active:scale-95"
              style={{ minHeight: 52, background: 'transparent', border: `1px solid ${t.border}`, color: t.mute }}
            >
              Back
            </button>
          )}
          <button
            type="button"
            onClick={handleNext}
            disabled={!canNext || saving}
            className="flex-1 rounded-xl font-grotesk text-[14.5px] font-semibold transition-all active:scale-[.98]"
            style={{
              minHeight: 52,
              background: canNext && !saving ? t.accent : t.surface,
              color: canNext && !saving ? 'var(--bg)' : t.mute,
              border: `1px solid ${canNext && !saving ? t.accent : t.border}`,
              opacity: canNext && !saving ? 1 : 0.55,
              cursor: canNext && !saving ? 'pointer' : 'not-allowed',
            }}
          >
            {saving ? 'Saving…' : isWelcome ? 'Get started' : isReview ? 'Looks right — finish' : 'Continue'}
          </button>
        </div>
      </div>
    </div>
  );
}
