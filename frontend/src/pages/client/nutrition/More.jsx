/** Everything that is not today's food, one row each, saying what is in it. */
import { memo } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../../components/Icon.jsx';
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { grams, n0 } from './day.js';

const Row = ({ as: As = 'button', icon, title, note, ...rest }) => (
  <As className="cl-row" {...(As === 'button' ? { type: 'button' } : {})} {...rest}>
    <span className="cl-chip" style={{ '--t': 'var(--m-nutrition)', '--tb': 'var(--m-nutrition-bg)' }}>{icon}</span>
    <span className="cl-row-body"><b>{title}</b>{note && <small>{note}</small>}</span>
    <span className="cl-chev"><Glyph name="right" size={18} sw={2.2} /></span>
  </As>
);

export default memo(function More({ target, supplements, onOpen }) {
  return (
    <nav className="card cl-list" aria-label="More for food">
      <Row icon={<Glyph name="saved" size={18} sw={1.8} />} title="Saved foods and meals" onClick={() => onOpen('saved')} />
      <Row icon={<Icon name="target" size={18} />} title="Daily target" aria-label="Edit daily target" onClick={() => onOpen('target')}
        note={target ? `${n0(target.calories)} kcal, ${grams(target.protein)} g protein` : 'Not set yet'} />
      <Row icon={<Glyph name="pill" size={18} sw={1.8} />} title="Supplements" onClick={() => onOpen('supplements')}
        note={supplements?.length ? supplements.map((s) => s.name).join(', ') : null} />
      <Row icon={<Glyph name="share" size={18} sw={1.8} />} title="Share a meal" onClick={() => onOpen('share')} />
      <Row as={Link} to="/app/client/nutrition-tracker" icon={<Icon name="calendar" size={18} />} title="Food history" note="Every day you logged" />
    </nav>
  );
});
