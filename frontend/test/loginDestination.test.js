import { describe, it, expect } from 'vitest';
import { opensManagerPortal, loginHome } from '../src/loginDestination.js';

// The sign-in tab is a navigation preference, never an authorization: the
// account's real role (from the server) decides, and the portal re-checks
// on the server. These pin that only the right accounts are sent there.
describe('which accounts sign in to the Manager Portal', () => {
  it('a MANAGER account always does, whatever tab was picked', () => {
    for (const tab of ['CLIENT', 'TRAINER', 'MANAGER', 'GYM_OWNER', null]) {
      expect(opensManagerPortal('MANAGER', tab)).toBe(true);
    }
  });

  it('a gym owner does only when they picked Manager', () => {
    expect(opensManagerPortal('GYM_OWNER', 'MANAGER')).toBe(true);
    expect(opensManagerPortal('GYM_OWNER', 'GYM_OWNER')).toBe(false);
    expect(opensManagerPortal('GYM_OWNER', null)).toBe(false);
  });

  it('picking Manager gives a trainer, client or platform admin nothing', () => {
    expect(opensManagerPortal('TRAINER', 'MANAGER')).toBe(false);
    expect(opensManagerPortal('CLIENT', 'MANAGER')).toBe(false);
    expect(opensManagerPortal('SUPER_ADMIN', 'MANAGER')).toBe(false); // the portal refuses them
    expect(opensManagerPortal(undefined, 'MANAGER')).toBe(false);
  });
});

describe("/login's signed-in destination", () => {
  it('swaps only the workspace for the portal', () => {
    expect(loginHome('GYM_OWNER', 'MANAGER', '/app/trainer')).toBe('/manager');
    expect(loginHome('GYM_OWNER', 'GYM_OWNER', '/app/trainer')).toBe('/app/trainer');
    expect(loginHome('TRAINER', 'MANAGER', '/app/trainer')).toBe('/app/trainer');
    expect(loginHome('CLIENT', 'MANAGER', '/app/client')).toBe('/app/client');
  });

  it('never skips the terms screen or the join-a-gym step', () => {
    expect(loginHome('GYM_OWNER', 'MANAGER', '/legal')).toBe('/legal');
    expect(loginHome('MANAGER', 'MANAGER', '/legal')).toBe('/legal');
    expect(loginHome('TRAINER', 'MANAGER', '/join')).toBe('/join');
  });
});
