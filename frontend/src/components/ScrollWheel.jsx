/** One drum on its own, for a whole number between two others (height,
 *  weight). The turning, the snapping and the keyboard are the pickers'
 *  (pick/Wheel.jsx). */
import { useMemo } from 'react';
import Wheel, { Drums } from './pick/Wheel.jsx';
import './pick/pick.css';

export default function ScrollWheel({ value, onChange, min, max, formatItem, style, className = '', label = 'Select a value' }) {
  const items = useMemo(() => Array.from({ length: max - min + 1 }, (_, i) => min + i), [min, max]);
  return (
    <div className={`pk-one ${className}`} style={style}>
      <Drums><Wheel items={items} index={Math.max(0, Math.min(items.length - 1, Math.round(value) - min))} onChange={(i) => onChange(items[i])} label={label} format={formatItem} /></Drums>
    </div>
  );
}
