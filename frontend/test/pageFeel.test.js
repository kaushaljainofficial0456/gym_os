import { describe, expect, it } from 'vitest';
import { isTabActive, wayTo } from '../src/components/shell/tabs.js';

const CLIENT = [
  { to: '/app/client', end: true }, { to: '/app/client/workout' }, { to: '/app/client/nutrition' }, { to: '/app/client/progress' }, { to: '/app/client/community' },
];
const OWNER = [
  { to: '/app/trainer', end: true },
  { to: '/app/trainer/clients', match: ['/app/trainer/clients', '/app/trainer/clients/:id'] },
  { to: '/app/trainer/more', match: ['/app/trainer/more', '/app/trainer/attendance', '/app/trainer/crowd'] },
];

describe('which side a page arrives from', () => {
  it('follows the tab bar', () => {
    expect(wayTo('/app/client', '/app/client/progress', 'PUSH', CLIENT)).toBe('next');
    expect(wayTo('/app/client/progress', '/app/client/nutrition', 'PUSH', CLIENT)).toBe('prev');
    expect(wayTo('/app/client/community', '/app/client', 'PUSH', CLIENT)).toBe('prev');
    // The bar's order wins over the direction of history: it is what you see.
    expect(wayTo('/app/client/progress', '/app/client/community', 'POP', CLIENT)).toBe('next');
  });
  it('goes deeper from the right and comes back from the left', () => {
    expect(wayTo('/app/client', '/app/client/profile', 'PUSH', CLIENT)).toBe('next');
    expect(wayTo('/app/client/profile', '/app/client', 'POP', CLIENT)).toBe('prev');
    expect(wayTo('/app/trainer/clients', '/app/trainer/clients/7', 'PUSH', OWNER)).toBe('next');
    expect(wayTo('/app/trainer/clients/7', '/app/trainer/clients', 'PUSH', OWNER)).toBe('prev');
    expect(wayTo('/app/client/settings', '/app/client/history', 'POP', CLIENT)).toBe('prev');
  });
  it('keeps the order of the pages in one section', () => {
    expect(wayTo('/app/trainer/attendance', '/app/trainer/crowd', 'PUSH', OWNER)).toBe('next');
    expect(wayTo('/app/trainer/crowd', '/app/trainer/attendance', 'PUSH', OWNER)).toBe('prev');
  });
  it('has no side for the first page or the same one', () => {
    expect(wayTo(null, '/app/client', 'POP', CLIENT)).toBe(null);
    expect(wayTo('/app/client', '/app/client', 'REPLACE', CLIENT)).toBe(null);
  });
});

it('a tab stands for its whole section', () => {
  expect(isTabActive(OWNER[1], '/app/trainer/clients/42')).toBe(true);
  expect(isTabActive(OWNER[0], '/app/trainer/clients')).toBe(false);
  expect(isTabActive(CLIENT[3], '/app/client/progress')).toBe(true);
});
