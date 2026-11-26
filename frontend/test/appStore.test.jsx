// Inside the Barbell Android app (Google Play), Barbell's own plans are not
// sold: Play requires its billing system for digital subscriptions bought in
// an app, so those screens show a note instead (components/billing/appStore.jsx).
// Gym membership payments are a physical service and are not affected.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { render, screen } from '@testing-library/react';

const ANDROID_APP = 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 GymOS-Android';
const CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...args) => apiMock(...args), downloadFile: vi.fn() }));
vi.mock('../src/components/PaymentCheckout.jsx', () => ({ default: () => <div data-testid="gateway" /> }));

const STATUS = {
  applies: true, access: 'locked', trialDaysLeft: 0, trialEndsAt: '2026-11-14T00:00:00.000Z', paidUntil: null,
  plans: [
    { id: 'monthly', name: 'Monthly', amount: 59, currency: 'INR', days: 30, line: 'Billed every month' },
    { id: 'yearly', name: 'Yearly', amount: 590, currency: 'INR', days: 365, line: 'Pay for 10 months, get 2 free' },
  ],
  receipts: [{ id: 'r1', number: 'BB-0001', amount: 59, plan: 'monthly', periodStart: '2026-10-01', periodEnd: '2026-10-31' }],
};

/** Loads Plan.jsx fresh with the given user agent, as the page reads it once. */
async function planAs(ua) {
  vi.resetModules();
  Object.defineProperty(window.navigator, 'userAgent', { value: ua, configurable: true });
  apiMock.mockImplementation(async (path) => (path === '/plan/status' ? STATUS : {}));
  const { default: Plan } = await import('../src/pages/client/Plan.jsx');
  render(<MemoryRouter><Plan locked /></MemoryRouter>);
  await screen.findByText('Your free trial has ended');
}

describe('inAndroidApp', () => {
  it('is true only in the Barbell Android app', async () => {
    const { inAndroidApp } = await import('../src/components/billing/appStore.jsx');
    expect(inAndroidApp(ANDROID_APP)).toBe(true);
    expect(inAndroidApp(CHROME)).toBe(false);
    expect(inAndroidApp('Mozilla/5.0 (Linux; Android 13; SM-S911B; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36')).toBe(false);
    expect(inAndroidApp('')).toBe(false);
  });
});

describe('The Barbell plan page', () => {
  afterEach(() => { apiMock.mockReset(); });

  it('sells the plan in a browser', async () => {
    await planAs(CHROME);
    expect(screen.getByRole('button', { name: 'Choose yearly' })).toBeTruthy();
    expect(screen.queryByText(/can't be bought in the Android app/)).toBeNull();
  });

  it('shows no prices or buy buttons in the Android app, but keeps receipts', async () => {
    await planAs(ANDROID_APP);
    expect(screen.queryByRole('button', { name: /Choose/ })).toBeNull();
    expect(screen.queryByText('₹590')).toBeNull();
    expect(screen.getByText("Barbell plans can't be bought in the Android app")).toBeTruthy();
    // The note never links anywhere: Play forbids steering to another way to pay.
    expect(screen.getByText("Barbell plans can't be bought in the Android app").closest('div').querySelector('a')).toBeNull();
    expect(screen.getByRole('button', { name: 'Receipt' })).toBeTruthy();
  });
});
