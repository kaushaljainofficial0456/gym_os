// Setup links are never emailed pointing at localhost or plain http in
// production (FRONTEND_URL unset falls back to http://localhost:5173).
import test from 'node:test';
import assert from 'node:assert/strict';
import { inviteLinkProblem } from '../src/services/manager/invites.js';

test('production refuses localhost and http setup links', () => {
  assert.match(inviteLinkProblem('http://localhost:5173/account/setup?token=x', 'production'), /localhost/);
  assert.match(inviteLinkProblem('http://127.0.0.1:5173/account/setup?token=x', 'production'), /localhost/);
  assert.match(inviteLinkProblem('http://www.barbell.co.in/account/setup?token=x', 'production'), /https/);
  assert.equal(inviteLinkProblem('https://www.barbell.co.in/account/setup?token=x', 'production'), null);
});

test('development and staging keep local links working', () => {
  assert.equal(inviteLinkProblem('http://localhost:5173/account/setup?token=x', 'development'), null);
  assert.equal(inviteLinkProblem('http://localhost:5173/account/setup?token=x', 'staging'), null);
});
