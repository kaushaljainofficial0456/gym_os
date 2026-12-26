/** Every milestone: one row per kind, with its steps. */
import { useState } from 'react';
import { Modal, Seg } from '../../../components/UI.jsx';
import Icon from '../../../components/Icon.jsx';
import { useUnits } from '../../../unitsContext.jsx';
import { ACHIEVEMENT_GROUPS } from '../../../achievements.js';
import { amount, useMilestones } from './Consistency.jsx';

export default function MilestonesSheet({ lifetime, onClose }) {
  const u = useUnits();
  const [group, setGroup] = useState(ACHIEVEMENT_GROUPS[0]);
  const all = useMilestones(lifetime);
  const inGroup = all.filter((a) => a.group === group);
  const kinds = [...new Set(inGroup.map((a) => a.familyId))].map((id) => inGroup.filter((a) => a.familyId === id));
  return (
    <Modal open onClose={onClose} title="Milestones" sub={`${all.filter((a) => a.earned).length} of ${all.length} reached`}>
      <div className="pg-kinds"><Seg label="Kind of milestone" options={ACHIEVEMENT_GROUPS.map((g) => ({ value: g, label: g }))} value={group} onChange={setGroup} /></div>
      <ul className="pg-steps" key={group}>
        {kinds.map((steps) => {
          const [a] = steps;
          const next = steps.find((s) => !s.earned);
          return (
            <li key={a.familyId}>
              <div>
                <span className="cl-chip" style={{ '--t': `var(--m-${a.hue})`, '--tb': `var(--m-${a.hue}-bg)`, '--s': '36px' }}><Icon name={a.icon} size={17} /></span>
                <span><b>{a.name}</b><small>{next ? (a.value ? `${amount(a, a.value, u)} so far` : next.description) : 'All reached'}</small></span>
              </div>
              <ol style={{ '--ta': `var(--m-${a.hue})` }}>
                {steps.map((s) => (
                  <li key={s.key} data-done={s.earned || undefined}>
                    {s.earned && <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.4 4.8 9 10 3" /></svg>}
                    {a.isWeight ? amount(a, s.tier, u) : s.tier.toLocaleString('en-IN')}
                    <span className="sr-only">{s.earned ? ' reached' : ' not yet'}</span>
                  </li>
                ))}
              </ol>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
