import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { useState } from 'react';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { DateField, DateTimeField, SelectField, TimeField } from '../src/components/pick/index.js';
import { addMonths, dayLabel, monthGrid, monthOf, timeLabel, minuteChoices } from '../src/components/pick/dates.js';

// jsdom has no layout: scrolling a drum is its onScroll with a new scrollTop.
Element.prototype.scrollTo = function scrollTo({ top }) { this.scrollTop = top; fireEvent.scroll(this); };
const settle = () => act(async () => { await new Promise((r) => { setTimeout(r, 40); }); });

const Held = ({ as: As, start = '', seen, ...rest }) => {
  const [v, setV] = useState(start);
  return <As aria-label="Field" value={v} onChange={(e) => { setV(e.target.value); seen?.(e.target.value); }} {...rest} />;
};
const field = () => screen.getByRole('button', { name: 'Field' });

describe('the dates the pickers work with', () => {
  it('keeps the 31st inside a short month, and starts weeks on Monday', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    const grid = monthGrid(monthOf('2026-12-26'));
    expect(grid[0].slice(0, 2)).toEqual([null, '2026-12-01']);      // a Tuesday
    expect(grid.flat().filter(Boolean)).toHaveLength(31);
  });
  it('says days and times in words', () => {
    expect(dayLabel('2026-12-26', '2026-12-26')).toBe('Today, 26 Dec');
    expect(dayLabel('2027-01-02', '2026-12-26')).toBe('Sat, 2 Jan 2027');
    expect(timeLabel('00:05')).toBe('12:05 AM');
    expect(timeLabel('12:00')).toBe('12:00 PM');
    expect(minuteChoices(5, 33)).toContain(33);
  });
});

describe('DateField', () => {
  it('answers like a date input: one tap gives YYYY-MM-DD and closes', async () => {
    const seen = vi.fn();
    render(<Held as={DateField} start="2026-12-10" seen={seen} />);
    expect(field().textContent).toMatch(/10 Dec/);
    fireEvent.click(field());
    const dialog = screen.getByRole('dialog', { name: 'Field' });
    fireEvent.click(within(dialog).getByRole('gridcell', { name: 'Thursday, 17 December 2026' }));
    expect(seen).toHaveBeenLastCalledWith('2026-12-17');
    expect(field().getAttribute('aria-expanded')).toBe('false');
  });
  it('does not offer days outside min and max, and offers Clear only when it may be empty', () => {
    const { unmount } = render(<Held as={DateField} start="2026-12-10" min="2026-12-05" max="2026-12-20" />);
    fireEvent.click(field());
    expect(screen.getByRole('gridcell', { name: /, 4 December 2026/ }).disabled).toBe(true);
    expect(screen.getByRole('gridcell', { name: /, 5 December 2026/ }).disabled).toBe(false);
    expect(screen.getByRole('gridcell', { name: /, 21 December 2026/ }).disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
    unmount();
    render(<Held as={DateField} start="2026-12-10" required />);
    fireEvent.click(field());
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });
  it('works from the keyboard, and Escape closes only the picker', () => {
    const outside = vi.fn();
    document.addEventListener('keydown', outside);
    render(<Held as={DateField} start="2026-12-10" />);
    fireEvent.click(field());
    const day = screen.getByRole('gridcell', { name: /, 10 December 2026/ });
    expect(document.activeElement).toBe(day);
    fireEvent.keyDown(day, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('gridcell', { name: /, 17 December 2026/ }));
    fireEvent.keyDown(document.activeElement, { key: 'PageDown' });
    expect(document.activeElement).toBe(screen.getByRole('gridcell', { name: /, 17 January 2027/ }));
    outside.mockClear();
    fireEvent.keyDown(document.activeElement, { key: 'Escape' });
    expect(outside).not.toHaveBeenCalled();
    expect(field().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(field());
    document.removeEventListener('keydown', outside);
  });
  it('a far day is set on drums and saved with Done', async () => {
    const seen = vi.fn();
    render(<Held as={DateField} far start="1999-05-31" max="2026-12-26" seen={seen} />);
    fireEvent.click(field());
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'Month' }), { key: 'ArrowDown' });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: /^Done/ }));
    expect(seen).toHaveBeenLastCalledWith('1999-06-30');            // June has no 31st
  });
});

describe('TimeField and DateTimeField', () => {
  it('gives HH:MM on a 24-hour clock', async () => {
    const seen = vi.fn();
    render(<Held as={TimeField} start="07:30" seen={seen} />);
    expect(field().textContent).toBe('7:30 AM');
    fireEvent.click(field());
    fireEvent.keyDown(screen.getByRole('listbox', { name: 'AM or PM' }), { key: 'ArrowDown' });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(seen).toHaveBeenLastCalledWith('19:30');
  });
  it('Escape keeps the time that was there', async () => {
    const seen = vi.fn();
    render(<Held as={TimeField} start="07:30" seen={seen} />);
    fireEvent.click(field());
    const hour = screen.getByRole('listbox', { name: 'Hour' });
    fireEvent.keyDown(hour, { key: 'ArrowDown' });
    await settle();
    fireEvent.keyDown(hour, { key: 'Escape' });
    expect(seen).not.toHaveBeenCalled();
  });
  it('sets the day, then its time', () => {
    const seen = vi.fn();
    render(<Held as={DateTimeField} start="2026-12-10T09:00" seen={seen} />);
    fireEvent.click(field());
    fireEvent.click(screen.getByRole('gridcell', { name: /, 12 December 2026/ }));
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('9:00 AM');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(seen).toHaveBeenLastCalledWith('2026-12-12T09:00');
  });
});

describe('SelectField', () => {
  it('reads <option> children and answers like a select', () => {
    const seen = vi.fn();
    render(<Held as={SelectField} start="b" seen={seen}><option value="">Any</option><option value="b">Bench</option>{['x', 'y'].map((v) => <option key={v} value={v}>Move {v}</option>)}</Held>);
    const box = screen.getByRole('combobox', { name: 'Field' });
    expect(box.textContent).toBe('Bench');
    fireEvent.click(box);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Any', 'Bench', 'Move x', 'Move y']);
    fireEvent.click(screen.getByRole('option', { name: 'Move y' }));
    expect(seen).toHaveBeenLastCalledWith('y');
  });
});

describe('one set of pickers, everywhere', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]));
  const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  it('is the same folder in the app and in the Admin Console', () => {
    const [a, b] = ['frontend', 'admin'].map((p) => path.join(root, p, 'src/components/pick'));
    expect(fs.readdirSync(b).sort()).toEqual(fs.readdirSync(a).sort());
    for (const f of fs.readdirSync(a)) expect(read(path.join(b, f)), f).toBe(read(path.join(a, f)));
  });
  it('leaves no browser-drawn date, time or list anywhere', () => {
    const bad = ['frontend/src', 'admin/src'].flatMap((d) => files(path.join(root, d))).filter((f) => /\.jsx$/.test(f)).filter((f) => {
      const code = read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      return /<select[\s>]/.test(code) || /type=["'](date|time|datetime-local|month|week)["']/.test(code);
    }).map((f) => path.relative(root, f));
    expect(bad).toEqual([]);
  });
});
