/** Stands in for a <select>: the same <option> children, the same
 *  onChange({ target: { value } }), and the app's own list instead of the
 *  browser's. */
import { Children, isValidElement, useMemo } from 'react';
import Select from './Select.jsx';

const words = (c) => Children.toArray(c).map((x) => (isValidElement(x) ? words(x.props.children) : String(x))).join('');
const read = (children, group) => Children.toArray(children).flatMap((c) => {
  if (!isValidElement(c)) return [];
  if (c.type === 'optgroup') return read(c.props.children, c.props.label);
  if (c.type !== 'option') return read(c.props.children, group);
  if (c.props.hidden) return [];
  const label = words(c.props.children);
  return [{ value: c.props.value ?? label, label, hint: c.props['data-hint'], disabled: c.props.disabled, group }];
});

export default function SelectField({ children, value, onChange, name, id, placeholder, required, ...rest }) {
  const options = useMemo(() => read(children), [children]);
  return (
    <Select {...rest} id={id} name={name} value={value} options={options} placeholder={placeholder || options[0]?.label || 'Choose…'} aria-required={required || undefined}
      onChange={(v) => { const target = { value: String(v), name, id }; onChange?.({ target, currentTarget: target }); }} />
  );
}
