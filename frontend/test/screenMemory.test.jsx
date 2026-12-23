// Screens remembered between visits (api.js screen memory + utils.js useFetch):
// instant on a second visit, never mixed between screens, users or after an edit.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { api, forgetScreens, setStoredUser, clearStoredUser } from '../src/api.js';
import { useFetch } from '../src/utils.js';

const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function Screen({ path, shape = (d) => d, label = 'x' }) {
  const { data, loading, reload } = useFetch(() => api(path).then(shape), [path]);
  return (
    <div>
      <span data-testid={`${label}-state`}>{loading ? 'loading' : 'ready'}</span>
      <span data-testid={`${label}-data`}>{data ? JSON.stringify(data) : ''}</span>
      <button type="button" onClick={() => reload()}>reload</button>
    </div>
  );
}

/** Answers each path from a table, counting calls; values can be changed between steps. */
function server(table) {
  return vi.fn(async (url) => json(table[url.replace(/^\/api/, '')]));
}

/** Like server(), but holds every answer until release() is called. */
function heldServer(table) {
  const waiting = [];
  const fn = vi.fn((url) => new Promise((res) => waiting.push(() => res(json(table[url.replace(/^\/api/, '')])))));
  fn.release = () => { while (waiting.length) waiting.shift()(); };
  return fn;
}
// What the browser paints first: effects + the microtasks before paint, no network.
const firstPaint = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

describe('screen memory', () => {
  beforeEach(() => { forgetScreens(); setStoredUser({ id: 'u1', org_id: 'g1', role: 'GYM_OWNER' }); });
  afterEach(() => { vi.unstubAllGlobals(); clearStoredUser(); });

  it('a screen opened the second time shows its last data at once, with no loading state, then refreshes', async () => {
    const table = { '/members': { n: 1 } };
    vi.stubGlobal('fetch', server(table));
    const first = render(<Screen path="/members" />);
    expect(screen.getByTestId('x-state').textContent).toBe('loading');
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toBe('{"n":1}'));
    first.unmount();

    table['/members'] = { n: 2 };
    const held = heldServer(table);
    vi.stubGlobal('fetch', held);
    render(<Screen path="/members" />);
    await firstPaint();
    // Before any network answer: the remembered data, already "ready".
    expect(screen.getByTestId('x-state').textContent).toBe('ready');
    expect(screen.getByTestId('x-data').textContent).toBe('{"n":1}');
    // And the fresh data swaps in behind it.
    await act(async () => { held.release(); });
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toBe('{"n":2}'));
  });

  it('two screens reading the same address each shape it their own way (never the other screen\'s result)', async () => {
    vi.stubGlobal('fetch', server({ '/me': { name: 'Asha', plan: 'Gold' } }));
    const a = render(<Screen path="/me" label="a" shape={(d) => d.name} />);
    await waitFor(() => expect(screen.getByTestId('a-data').textContent).toBe('"Asha"'));
    a.unmount();
    vi.stubGlobal('fetch', heldServer({ '/me': { name: 'Asha', plan: 'Gold' } }));
    render(<Screen path="/me" label="b" shape={(d) => d.plan} />);
    await firstPaint();
    expect(screen.getByTestId('b-data').textContent).toBe('"Gold"');
  });

  it('different members (different addresses) never share', async () => {
    vi.stubGlobal('fetch', server({ '/clients/1': { name: 'Asha' }, '/clients/2': { name: 'Ravi' } }));
    const a = render(<Screen path="/clients/1" />);
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toMatch(/Asha/));
    a.unmount();
    vi.stubGlobal('fetch', heldServer({ '/clients/2': { name: 'Ravi' } }));
    render(<Screen path="/clients/2" />);
    await firstPaint();
    expect(screen.getByTestId('x-state').textContent).toBe('loading');
    expect(screen.getByTestId('x-data').textContent).not.toMatch(/Asha/);
  });

  it('saving anything forgets every screen: nothing from before your own edit is shown', async () => {
    const table = { '/members': { n: 1 }, '/members/1': { ok: true } };
    vi.stubGlobal('fetch', server(table));
    const a = render(<Screen path="/members" />);
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toBe('{"n":1}'));
    a.unmount();
    await api('/members/1', { method: 'PUT', body: '{}' });
    vi.stubGlobal('fetch', heldServer(table));
    render(<Screen path="/members" />);
    await firstPaint();
    expect(screen.getByTestId('x-state').textContent).toBe('loading');
  });

  it('another account on the same device never sees the last one\'s screens', async () => {
    vi.stubGlobal('fetch', server({ '/members': { gym: 'one' } }));
    const a = render(<Screen path="/members" />);
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toMatch(/one/));
    a.unmount();
    clearStoredUser();
    setStoredUser({ id: 'u2', org_id: 'g2', role: 'GYM_OWNER' });
    vi.stubGlobal('fetch', heldServer({ '/members': { gym: 'two' } }));
    render(<Screen path="/members" />);
    await firstPaint();
    expect(screen.getByTestId('x-data').textContent).toBe('');
  });

  it('reload() after an action keeps the screen on view (no loading flash) and swaps fresh data in', async () => {
    const table = { '/foods': { n: 1 } };
    vi.stubGlobal('fetch', server(table));
    render(<Screen path="/foods" />);
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toBe('{"n":1}'));
    table['/foods'] = { n: 2 };
    const states = [];
    const obs = new MutationObserver(() => states.push(screen.getByTestId('x-state').textContent));
    obs.observe(document.body, { subtree: true, characterData: true, childList: true });
    await act(async () => { screen.getByText('reload').click(); });
    await waitFor(() => expect(screen.getByTestId('x-data').textContent).toBe('{"n":2}'));
    obs.disconnect();
    expect(states).not.toContain('loading');
  });

  it('a write inside a loader is never remembered', async () => {
    vi.stubGlobal('fetch', server({ '/thing': { n: 1 } }));
    function Writer() {
      const { data, loading } = useFetch(() => api('/thing', { method: 'POST', body: '{}' }), []);
      return <span data-testid="w">{loading ? 'loading' : JSON.stringify(data)}</span>;
    }
    const a = render(<Writer />);
    await waitFor(() => expect(screen.getByTestId('w').textContent).toBe('{"n":1}'));
    a.unmount();
    vi.stubGlobal('fetch', heldServer({ '/thing': { n: 1 } }));
    render(<Writer />);
    await firstPaint();
    expect(screen.getByTestId('w').textContent).toBe('loading');
  });
});

describe('reads asked for twice at once', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('go to the network once, and each caller gets its own copy', async () => {
    forgetScreens();
    vi.stubGlobal('fetch', server({ '/list': { items: [1, 2] } }));
    const [a, b] = await Promise.all([api('/list'), api('/list')]);
    expect(fetch).toHaveBeenCalledTimes(1);
    a.items.push(3);
    expect(b.items).toEqual([1, 2]);
  });
});
