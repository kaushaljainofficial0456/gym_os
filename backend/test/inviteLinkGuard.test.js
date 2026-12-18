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

import { emailSetupProblem } from '../src/services/manager/invites.js';

test('production needs a real provider and a verified sender, and says which setting is wrong', () => {
  const resend = (from) => ({ provider: 'resend', from });
  assert.match(emailSetupProblem({ provider: 'mock', from: 'x' }, 'production', {}), /EMAIL_PROVIDER=resend and RESEND_API_KEY/);
  assert.match(emailSetupProblem(resend('Barbell <onboarding@resend.dev>'), 'production', {}), /EMAIL_FROM is not set/);
  assert.match(emailSetupProblem(resend('Barbell <onboarding@resend.dev>'), 'production', { EMAIL_FROM: 'Barbell <onboarding@resend.dev>' }), /test domain/);
  assert.match(emailSetupProblem(resend('not an address'), 'production', { EMAIL_FROM: 'not an address' }), /not a valid sender/);
  assert.equal(emailSetupProblem(resend('Barbell <hello@barbell.co.in>'), 'production', { EMAIL_FROM: 'Barbell <hello@barbell.co.in>' }), null);
  assert.equal(emailSetupProblem(resend('hello@barbell.co.in'), 'production', { EMAIL_FROM: 'hello@barbell.co.in' }), null);
  assert.equal(emailSetupProblem({ provider: 'mock', from: 'x' }, 'development', {}), null, 'local development keeps the mock outbox');
});
