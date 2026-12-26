import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import source from '../src/pages/Login.jsx?raw';

const login = vi.fn();
vi.mock('../src/auth.jsx', () => ({ useAuth: () => ({ login, signInWithGoogle: vi.fn() }) }));
vi.mock('../src/brand/BrandProvider.jsx', () => ({
  readLastGym: () => null,
  useBrand: () => ({ brand: null, setGuestBrand: () => {}, forgetLastGym: () => {} }),
}));
vi.mock('../src/googleIdentity.js', () => ({ loadGoogleIdentity: () => Promise.resolve() }));
vi.mock('../src/themeContext.jsx', () => ({ useTheme: () => ({ resolved: 'light' }) }));
const { default: Login } = await import('../src/pages/Login.jsx');

describe('the demo on the sign-in screen', () => {
  beforeEach(() => { login.mockReset(); localStorage.clear(); });
  const open = () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/login', state: { view: 'signin' } }]}><Login /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Explore the demo' }));
  };

  it('asks for a password first, then opens the chosen role with what was typed', async () => {
    login.mockResolvedValue({ role: 'GYM_OWNER', name: 'Maya' });
    open();
    expect(login).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: 'Owner' }));
    fireEvent.change(screen.getByLabelText('Demo password'), { target: { value: ' guest-pass ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open the owner demo' }));
    await waitFor(() => expect(login).toHaveBeenCalledWith('owner@ironforge.in', 'guest-pass'));
  });

  it('shows a wrong password under the demo field, not on the normal form', async () => {
    login.mockRejectedValue(new Error('That demo password is not right.'));
    open();
    fireEvent.change(screen.getByLabelText('Demo password'), { target: { value: 'nope-nope' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open the client demo' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That demo password is not right.');
    expect(document.getElementById('demo-password').getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('password').getAttribute('aria-invalid')).toBe(null);
  });

  it('does not carry the seeded password in the page code', () => {
    expect(source).not.toContain('demo1234');
  });
});
