/**
 * LOG A PAST CARDIO OR SPORT SESSION — the run you did this morning, or
 * the hour of badminton last night.
 *
 * THIS COULD NOT EXIST BEFORE, because cardio was never stored. A live
 * session lived in React state, showed a calorie summary and vanished;
 * there was no table, no endpoint and nowhere for a past one to go. With
 * cardio_sessions behind it, logging one afterwards is the same write the
 * live session now makes, with a date and a duration you type instead of
 * a timer you ran.
 *
 * ONE ACTIVITY PER SESSION, deliberately. The live flow supports several
 * bouts back to back because that is how a gym cardio block works; a
 * remembered session is "I played football for an hour", and asking
 * someone to build a multi-bout structure from memory would be a worse
 * form for the commoner case. Log two if you did two.
 *
 * THE CALORIE FIGURE IS AN ESTIMATE and says so. It is a MET model
 * applied to your body mass -- good for comparing your Tuesday to your
 * Thursday, not for balancing against what you ate.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { Sheet } from '../../components/UI.jsx';
import {
  activityName, activityFields, estimateKcal, usesEffortLevel, EFFORTS,
} from '../../cardioActivities.js';
import { DateField } from '../../components/pick/index.js';
import Icon from '../../components/Icon.jsx';
import Choice from '../../components/workout/Choice.jsx';
import Stepper from '../../components/workout/Stepper.jsx';
import { ActivityList } from '../../components/workout/Sheets.jsx';
import { CardioFields } from '../../components/workout/CardioLive.jsx';
import { defaultParams } from '../../components/workout/cardioSession.js';
import { Roll } from '../../design/motion/roll.jsx';
import { localDateKey } from '../../utils.js';

export default function LogPastCardio({ open, onClose, onSaved, bodyWeightKg, toast }) {
  const [date, setDate] = useState(() => localDateKey(new Date()));
  const [activityId, setActivityId] = useState(null);
  const [minutes, setMinutes] = useState(45);
  const [effort, setEffort] = useState('moderate');
  const [params, setParams] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!open) return;
    setDate(localDateKey(new Date()));
    setActivityId(null); setMinutes(45);
    setEffort('moderate'); setParams({}); setError(null);
  }, [open]);

  // Seed each field from its own placeholder so the estimate is live from
  // the moment an activity is picked, rather than zero until you type.
  // (cardioSession.defaultParams leaves an optional one, like a machine's
  // power, empty: it would outrank the resistance the member did set.)
  const pickActivity = (id) => { setActivityId(id); setParams(defaultParams(id)); };

  const kcal = useMemo(() => (activityId
    ? estimateKcal({ activityId, minutes, bodyWeightKg, params, effort })
    : 0), [activityId, minutes, bodyWeightKg, params, effort]);

  const today = localDateKey(new Date());
  const canSave = !!activityId && Number(minutes) > 0 && date <= today;

  const save = async () => {
    setSaving(true); setError(null);
    try {
      await api('/me/cardio', {
        method: 'POST',
        body: JSON.stringify({
          activity_id: activityId,
          activity_name: activityName(activityId),
          date,
          duration_sec: Math.round(Number(minutes) * 60),
          effort: usesEffortLevel(activityId) ? effort : undefined,
          params,
          kcal: kcal || null,
          source: 'manual_retroactive',
        }),
      });
      toast?.(kcal ? `${activityName(activityId)} logged · ~${kcal} kcal` : `${activityName(activityId)} logged`);
      onSaved?.();
      onClose?.();
    } catch (e) {
      setError(e.message || "Couldn't save that session. Try again.");
    }
    setSaving(false);
  };

  const fields = activityFields(activityId);
  const step = (by) => setMinutes((m) => Math.min(600, Math.max(5, (Number(m) || 0) + by * 5)));
  return (
    <Sheet open={open} onClose={onClose} onBack={activityId ? () => setActivityId(null) : undefined}
      title={activityId ? activityName(activityId) : 'Log cardio or a sport'} sub={activityId ? 'What you already did' : 'A run, a ride or a game you already did'}
      footer={activityId ? <button type="button" className="btn-primary btn-lg btn-block" disabled={!canSave || saving} data-loading={saving ? 'true' : undefined} onClick={save}>Save session</button> : null}>
      {!activityId ? <ActivityList onPick={pickActivity} /> : (
        <div className="wk-sheet">
          <label className="wk-field"><span className="wk-label">Date</span>
            <DateField required value={date} max={today} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
          </label>
          <div className="wk-dials">
            <Stepper label="Minutes" onStep={step} less={Number(minutes) > 5} more={Number(minutes) < 600}>
              <input type="number" inputMode="numeric" min="1" max="600" value={minutes} aria-label="Minutes" onFocus={(e) => e.target.select()} onChange={(e) => setMinutes(e.target.value)} />
            </Stepper>
          </div>
          {fields.length > 0 && <CardioFields fields={fields} vals={params} onChange={setParams} idPrefix="past" />}
          {/* Offered only where it means something: for a run, the speed IS the
              effort, and a light/hard picker on top would double-count it. */}
          {usesEffortLevel(activityId) && (
            <div>
              <p className="wk-label">How hard</p>
              <Choice label="How hard" value={effort} onChange={setEffort} options={EFFORTS.map((e) => [e.key, e.label])} />
              <p className="wk-daynote">{EFFORTS.find((e) => e.key === effort)?.hint}</p>
            </div>
          )}
          <div className="card wk-burn">
            <Icon name="flame" size={22} />
            <p><b><Roll value={kcal || 0} /></b> kcal<small>{bodyWeightKg ? 'Estimated from your weight, the time and the effort' : 'Add your weight in Profile for a closer estimate'}</small></p>
          </div>
          {error && <p role="alert" className="wk-alert">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}
