import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// Every number on the Results screen comes from the server's analytics; the
// screen only adds the campaigns up and shows percentages.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...args) => apiMock(...args) }));
const { default: Results } = await import('../src/components/trainer/comms/Results.jsx');

const camp = (o) => ({
  id: 'r1', name: 'Stopped coming', members: 10, calls: 10, connected: 6, messages: 0, delivered: 0, responses: 4, callbacks: 1, opt_outs: 0,
  visited_within_7d: 5, renewed_within_14d: 2, spend: 120, cost_per_return: 24, ...o,
});

describe('AI Communication results', () => {
  beforeEach(() => apiMock.mockReset());

  it('adds up every campaign and shows what members did after contact', async () => {
    apiMock.mockResolvedValue({ days: 30, campaigns: [camp(), camp({ id: 'r2', name: 'Membership ending', members: 10, calls: 0, connected: 0, messages: 10, delivered: 9, visited_within_7d: 1, renewed_within_14d: 6, spend: 80, cost_per_return: 80, callbacks: 0, opt_outs: 2 })] });
    render(<Results />);
    expect(await screen.findByText('Stopped coming')).toBeTruthy();
    expect(apiMock).toHaveBeenCalledWith('/followups/analytics?days=30');
    expect(screen.getByText('20')).toBeTruthy(); // members contacted
    expect(screen.getByText('₹200')).toBeTruthy(); // spent
    expect(screen.getByText('6 of 10')).toBeTruthy(); // calls connected
    expect(screen.getByText('9 of 10')).toBeTruthy(); // messages delivered
    expect(screen.getByText('2 asked to stop')).toBeTruthy();
    expect(screen.getByText(/not proof that the contact caused it/)).toBeTruthy();
  });

  it('changes the period and explains an empty result', async () => {
    apiMock.mockResolvedValue({ days: 30, campaigns: [] });
    render(<Results />);
    expect(await screen.findByText(/No campaign has contacted anyone in the last 30 days/)).toBeTruthy();
    apiMock.mockResolvedValue({ days: 90, campaigns: [] });
    fireEvent.click(screen.getByRole('button', { name: '90 days' }));
    await waitFor(() => expect(apiMock).toHaveBeenCalledWith('/followups/analytics?days=90'));
    expect(await screen.findByText(/in the last 90 days/)).toBeTruthy();
  });
});
