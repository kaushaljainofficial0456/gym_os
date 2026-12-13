import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Class booking. Seats, the waitlist, eligibility and every permission come
// from the server; these tests check the screens show it faithfully, hide
// what a front-desk manager cannot do, and send exactly what the API expects.
const apiMock = vi.fn();
vi.mock('../src/api.js', () => ({ api: (...a) => apiMock(...a), downloadFile: vi.fn() }));

const { PortalCtx, makePortal } = await import('../src/pages/manager/portal.jsx');
const { default: ManagerClasses } = await import('../src/pages/manager/Classes.jsx');
const { default: ClassSession } = await import('../src/pages/manager/ClassSession.jsx');
const { default: MemberClassesCard } = await import('../src/components/classes/MemberClassesCard.jsx');
const { default: MyClasses } = await import('../src/pages/client/Classes.jsx');
const { default: TrainerClasses } = await import('../src/pages/trainer/Classes.jsx');
const { SettingsFields, emptySettings, settingsBody } = await import('../src/components/documents/DocumentForms.jsx');
const shared = await import('../src/components/classes/classShared.jsx');

function route(path, url, el, perms, role = 'MANAGER') {
  const tree = (
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path={path} element={el} />
        <Route path="*" element={<div data-testid="elsewhere" />} />
      </Routes>
    </MemoryRouter>
  );
  return render(perms ? <PortalCtx.Provider value={makePortal({ role, permissions: perms })}>{tree}</PortalCtx.Provider> : tree);
}

/** Route api() calls by method + path. Unknown calls fail the test loudly. */
function serve(table) {
  apiMock.mockImplementation((path, opts = {}) => {
    const key = `${opts.method || 'GET'} ${path.split('?')[0]}`;
    const h = table[key];
    if (!h) return Promise.reject(new Error(`unexpected ${key}`));
    if (typeof h === 'function') { try { return Promise.resolve(h(path, opts)); } catch (e) { return Promise.reject(e); } }
    return Promise.resolve(h);
  });
}
const apiError = (status, data) => Object.assign(new Error(data.error), { status, data });
const bodyOf = (method, path) => JSON.parse(apiMock.mock.calls.find((c) => c[0].startsWith(path) && c[1]?.method === method)[1].body || '{}');

const TODAY = '2026-12-14';
const future = (min) => new Date(Date.now() + min * 60_000).toISOString();
const session = (over = {}) => ({
  id: 'cls_1', classTypeId: 'ctp_1', name: 'Spin 45', category: null, color: '#2f6fed', description: null, kind: 'GROUP', scheduleId: null,
  branchId: null, branchName: null, trainerId: 'tr_1', trainerName: 'Coach Asha', startsAt: future(48 * 60), endsAt: future(48 * 60 + 45),
  date: '2026-12-16', time: '18:00', durationMin: 45, timezone: 'Asia/Kolkata', capacity: 12, booked: 10, spotsLeft: 2,
  waitlistCapacity: 5, waitlisted: 0, bookingWindowDays: 14, cancelCutoffMin: 120, notes: null, status: 'SCHEDULED', cancelReason: null, cancelledAt: null,
  ...over,
});
const TYPES = [{ id: 'ctp_1', name: 'Spin 45', status: 'ACTIVE', defaultDurationMin: 45, defaultCapacity: 12, color: '#2f6fed' }];
const overview = (over = {}) => ({
  from: TODAY, to: '2026-12-20', today: TODAY, sessions: [session()], classTypes: TYPES,
  coaches: [{ id: 'tr_1', name: 'Coach Asha' }], branches: [], canBook: true, canManage: false, ...over,
});
const booking = (over = {}) => ({
  id: 'cbk_1', sessionId: 'cls_1', clientId: 'c1', memberName: 'Rahul Sharma', memberEmail: 'r@x', status: 'BOOKED', source: 'MEMBER',
  bookedAt: '2026-12-13T10:00:00Z', waitlistedAt: null, promotedAt: null, cancelledAt: null, cancelReason: null, attendedAt: null, markedAt: null, ...over,
});

beforeEach(() => { apiMock.mockReset(); });

/* ─────────────── helpers ─────────────── */

describe('class helpers', () => {
  it('formats times, days, durations, cutoffs and places', () => {
    expect(shared.timeLabel('07:05')).toBe('7:05 am');
    expect(shared.timeLabel('12:00')).toBe('12:00 pm');
    expect(shared.timeLabel('00:30')).toBe('12:30 am');
    expect(shared.addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(shared.addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(shared.dayLabel('2026-12-16')).toBe('Wed 16 Dec');
    expect(shared.relativeDay('2026-12-15', '2026-12-14')).toBe('Tomorrow');
    expect(shared.weekStart('2026-12-20')).toBe('2026-12-14'); // Sunday -> Monday before
    expect(shared.durationLabel(90)).toBe('1 h 30 min');
    expect(shared.cutoffLabel(120)).toBe('2 hours');
    expect(shared.cutoffLabel(1440)).toBe('1 day');
    expect(shared.cutoffLabel(0)).toBe('any time before it starts');
    expect(shared.seatsText({ capacity: 12, booked: 12, waitlisted: 3, spotsLeft: 0, status: 'SCHEDULED' })).toBe('Full · 3 waiting');
    expect(shared.seatsText({ capacity: 12, booked: 4, waitlisted: 0, spotsLeft: 8, status: 'SCHEDULED' })).toBe('8 of 12 left');
  });
});

/* ─────────────── manager: the classes page ─────────────── */

describe('manager: classes', () => {
  it('is forbidden without a classes permission, and asks the server nothing', () => {
    route('/manager/classes', '/manager/classes', <ManagerClasses />, ['members.view']);
    expect(screen.getByText("You don't have access to classes")).toBeTruthy();
    expect(apiMock).not.toHaveBeenCalled();
  });

  it('the week: sessions by day with places; a front-desk manager cannot add classes', async () => {
    serve({ 'GET /classes/overview': overview() });
    route('/manager/classes', '/manager/classes', <ManagerClasses />, ['bookings.manage']);
    expect(await screen.findByText('Spin 45')).toBeTruthy();
    expect(screen.getByText('10/12')).toBeTruthy();
    expect(screen.getByText('6:00 pm')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a class' })).toBeNull();
    expect(screen.getAllByText('No classes.').length).toBe(6);
    fireEvent.click(screen.getByRole('button', { name: 'Next week' }));
    await waitFor(() => expect(apiMock).toHaveBeenLastCalledWith('/classes/overview?from=2026-12-21&to=2026-12-27'));
  });

  it('with nothing set up, the owner is sent to create a class type', async () => {
    serve({
      'GET /classes/overview': overview({ sessions: [], classTypes: [], canManage: true }),
      'GET /classes/types': { classTypes: [], canManage: true },
    });
    route('/manager/classes', '/manager/classes', <ManagerClasses />, ['bookings.manage', 'classes.manage'], 'GYM_OWNER');
    expect(await screen.findByText('No classes yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a class type' }));
    expect(await screen.findByText('No class types yet')).toBeTruthy();
  });

  it('creating a class type sends the shape the API expects', async () => {
    serve({ 'GET /classes/types': { classTypes: [], canManage: true }, 'POST /classes/types': { id: 'ctp_9', name: 'Yoga' } });
    route('/manager/classes', '/manager/classes?tab=types', <ManagerClasses />, ['classes.manage']);
    // The header button and the empty state's button both open the form.
    fireEvent.click((await screen.findAllByRole('button', { name: 'New class type' }))[0]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByPlaceholderText('e.g. Spin 45'), { target: { value: '  Yoga  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add class type' }));
    await waitFor(() => expect(bodyOf('POST', '/classes/types')).toEqual({ name: 'Yoga', category: null, description: null, color: '#2f6fed', defaultDurationMin: 60, defaultCapacity: 20 }));
  });

  it('the timetable: entries by weekday; ending one lists the booked classes it kept', async () => {
    const sched = { id: 'csc_1', classTypeId: 'ctp_1', className: 'Spin 45', color: '#2f6fed', weekday: 2, startTime: '07:00', durationMin: 45, capacity: 12, waitlistCapacity: 3, trainerName: 'Coach Asha', branchName: null, validUntil: null, status: 'ACTIVE' };
    serve({
      'GET /classes/schedules': { schedules: [sched], classTypes: TYPES, coaches: [], branches: [], canManage: true },
      'POST /classes/schedules/csc_1/end': { schedule: { ...sched, status: 'ENDED' }, removed: 4, kept: [session({ date: '2026-12-15', time: '07:00', booked: 3 })] },
    });
    route('/manager/classes', '/manager/classes?tab=timetable', <ManagerClasses />, ['classes.manage']);
    expect(await screen.findByText('Tuesday')).toBeTruthy();
    expect(screen.getByText(/12 places \+ 3 waitlist/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End Spin 45 on Tuesday' }));
    fireEvent.click(await screen.findByRole('button', { name: 'End it' }));
    expect(await screen.findByText(/kept its original time/)).toBeTruthy();
    expect(screen.getByText(/Tue 15 Dec, 7:00 am · 3 booked/)).toBeTruthy();
  });
});

/* ─────────────── manager: one class ─────────────── */

describe('manager: one class', () => {
  const detail = (over = {}) => ({
    session: session(), roster: [booking()], waitlist: [booking({ id: 'cbk_2', clientId: 'c2', memberName: 'Priya Nair', status: 'WAITLISTED', position: 1 })],
    cancelled: [], canBook: true, canManage: false, ...over,
  });

  it('front desk: books a member in, and shows why the server refused one', async () => {
    serve({
      'GET /classes/sessions/cls_1': detail(),
      'GET /manager/members': { members: [{ id: 'c3', name: 'Neha Gupta', email: 'n@x' }, { id: 'c4', name: 'Arjun Mehta', email: 'a@x' }] },
      'POST /classes/sessions/cls_1/bookings': (path, opts) => {
        if (JSON.parse(opts.body).clientId === 'c4') throw apiError(403, { error: 'The membership ended on 2026-11-30.', code: 'not_eligible', reasons: [{ code: 'MEMBERSHIP_EXPIRED', message: 'The membership ended on 2026-11-30.' }] });
        return { booking: booking({ id: 'cbk_3', clientId: 'c3' }), position: null, alreadyBooked: false };
      },
    });
    route('/manager/classes/sessions/:id', '/manager/classes/sessions/cls_1', <ClassSession />, ['bookings.manage', 'members.view']);
    expect(await screen.findByText('Rahul Sharma')).toBeTruthy();
    expect(screen.getByText('#1')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel class' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Book a member' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Book Arjun Mehta' }));
    expect(await within(dialog).findByText(/can't be booked: The membership ended on 2026-11-30\./)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Book Neha Gupta' }));
    expect(await screen.findByText('Neha Gupta is booked')).toBeTruthy();
    expect(bodyOf('POST', '/classes/sessions/cls_1/bookings')).toEqual({ clientId: 'c4' });
  });

  it('marks attendance and cancels a booking (late, with the waiver offered)', async () => {
    const soon = session({ startsAt: future(30), endsAt: future(75) });
    serve({
      'GET /classes/sessions/cls_1': detail({ session: soon }),
      'POST /classes/bookings/cbk_1/attendance': { booking: booking({ status: 'ATTENDED' }), changed: true },
      'POST /classes/bookings/cbk_1/cancel': { booking: booking({ status: 'CANCELLED' }), late: false },
    });
    route('/manager/classes/sessions/:id', '/manager/classes/sessions/cls_1', <ClassSession />, ['bookings.manage']);
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Rahul Sharma attended' }));
    await waitFor(() => expect(bodyOf('POST', '/classes/bookings/cbk_1/attendance')).toEqual({ status: 'ATTENDED' }));
    fireEvent.click(screen.getByRole('button', { name: "Cancel Rahul Sharma's booking" }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }));
    await waitFor(() => expect(bodyOf('POST', '/classes/bookings/cbk_1/cancel')).toEqual({ waiveLate: true }));
  });

  it('classes.manage: cancels the class with a reason members will see', async () => {
    serve({
      'GET /classes/sessions/cls_1': detail({ canManage: true }),
      'GET /classes/schedules': { schedules: [], classTypes: TYPES, coaches: [], branches: [] },
      'POST /classes/sessions/cls_1/cancel': { ...detail({ session: session({ status: 'CANCELLED' }) }), cancelledBookings: 2 },
    });
    route('/manager/classes/sessions/:id', '/manager/classes/sessions/cls_1', <ClassSession />, ['bookings.manage', 'classes.manage']);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel class' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/10 booked and 0 waiting/)).toBeTruthy();
    fireEvent.change(within(dialog).getByPlaceholderText('e.g. Coach unwell'), { target: { value: 'Power cut' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel class' }));
    expect(await screen.findByText('Class cancelled. 2 members were told.')).toBeTruthy();
    expect(bodyOf('POST', '/classes/sessions/cls_1/cancel')).toEqual({ reason: 'Power cut' });
  });

  it('a member page card lists upcoming classes and counts late cancels and no-shows', async () => {
    const line = (id, status, name = 'Spin 45') => ({ id, status, position: null, session: { id: `s_${id}`, name, date: '2026-12-16', time: '18:00', status: 'SCHEDULED' } });
    serve({ 'GET /classes/clients/c1/bookings': { upcoming: [line('a', 'BOOKED')], history: [line('b', 'LATE_CANCELLED'), line('c', 'NO_SHOW'), line('d', 'ATTENDED')] } });
    route('/m', '/m', <MemberClassesCard clientId="c1" />);
    expect(await screen.findByText('1 late cancel · 1 no-show')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Upcoming classes' })).getByText('Spin 45')).toBeTruthy();
  });
});

/* ─────────────── member ─────────────── */

describe('member: classes', () => {
  const browse = (sessions, over = {}) => ({ enabled: true, from: TODAY, to: '2026-12-27', today: TODAY, sessions, classTypes: TYPES, branches: [], ...over });

  it('a member of no gym is told why, not shown an empty list', async () => {
    serve({ 'GET /classes/mine/sessions': { enabled: false, reason: 'no_gym', sessions: [] } });
    route('/c', '/c', <MyClasses />);
    expect(await screen.findByText('No gym classes')).toBeTruthy();
  });

  it('books a place, joins a waitlist, and says plainly why one cannot be booked', async () => {
    const day = '2026-12-14';
    serve({
      'GET /classes/mine/sessions': browse([
        { ...session({ id: 'a', date: day, time: '07:00', name: 'Spin 45' }), myBooking: null, canBook: true, action: 'BOOK', blocked: null },
        { ...session({ id: 'b', date: day, time: '09:00', name: 'Yoga', booked: 12, spotsLeft: 0, waitlisted: 2 }), myBooking: null, canBook: true, action: 'WAITLIST', blocked: null },
        { ...session({ id: 'c', date: day, time: '19:00', name: 'HIIT' }), myBooking: null, canBook: false, action: null, blocked: { code: 'DOCUMENTS_PENDING', message: 'Sign "Class waiver" first.', reasons: [{ code: 'DOCUMENTS_PENDING', documents: [{ documentId: 'gdoc_1', title: 'Class waiver' }] }] } },
      ]),
      'GET /classes/mine/bookings': { upcoming: [], history: [] },
      'POST /classes/mine/sessions/a/book': { booking: booking(), position: null, alreadyBooked: false },
      'POST /classes/mine/sessions/b/book': { booking: booking({ status: 'WAITLISTED' }), position: 3, alreadyBooked: false },
    });
    route('/c', '/c', <MyClasses />);
    expect(await screen.findByText('Sign "Class waiver" first.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign Class waiver' }).getAttribute('href')).toBe('/app/client/documents/gdoc_1');
    expect(screen.queryByRole('button', { name: /HIIT/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Book Spin 45 at 7:00 am' }));
    expect(await screen.findByText('Booked: Spin 45, Today at 7:00 am')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Join the waitlist for Yoga at 9:00 am' }));
    expect(await screen.findByText("You're on the waitlist (#3)")).toBeTruthy();
    expect(apiMock.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => c[0])).toEqual(['/classes/mine/sessions/a/book', '/classes/mine/sessions/b/book']);
  });

  it('cancelling inside the cutoff warns that it counts as late', async () => {
    const soon = session({ id: 'a', date: TODAY, time: '07:00', startsAt: future(60), cancelCutoffMin: 120 });
    serve({
      'GET /classes/mine/sessions': browse([{ ...soon, myBooking: { id: 'cbk_1', status: 'BOOKED', position: null, canCancel: true }, canBook: false, action: null, blocked: null }]),
      'GET /classes/mine/bookings': { upcoming: [], history: [] },
      'POST /classes/mine/bookings/cbk_1/cancel': { booking: booking({ status: 'LATE_CANCELLED' }), late: true },
    });
    route('/c', '/c', <MyClasses />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('late cancellation')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel booking' }));
    expect(await screen.findByText('Booking cancelled (late cancellation)')).toBeTruthy();
  });

  it('a booking whose attendance is recorded offers no Cancel (the server would refuse it)', async () => {
    serve({
      'GET /classes/mine/sessions': browse([{ ...session({ id: 'a', date: TODAY }), myBooking: { id: 'cbk_1', status: 'ATTENDED', position: null, canCancel: false }, canBook: false, action: null, blocked: null }]),
      'GET /classes/mine/bookings': { upcoming: [], history: [] },
    });
    route('/c', '/c', <MyClasses />);
    expect(await screen.findByText('Attended')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Book / })).toBeNull();
  });

  it('my bookings: upcoming with their waitlist place, and history', async () => {
    const s = { id: 's1', name: 'Yoga', color: null, date: '2026-12-16', time: '09:00', status: 'SCHEDULED', startsAt: future(48 * 60) };
    serve({
      'GET /classes/mine/sessions': browse([]),
      'GET /classes/mine/bookings': {
        upcoming: [{ id: 'cbk_1', status: 'WAITLISTED', position: 2, canCancel: true, session: s, cancelCutoffAt: future(46 * 60) }],
        history: [{ id: 'cbk_0', status: 'CANCELLED', session: { ...s, id: 's0', status: 'CANCELLED', date: '2026-12-01' } }],
      },
    });
    route('/c', '/c', <MyClasses />);
    fireEvent.click(await screen.findByRole('tab', { name: /My bookings/ }));
    expect(await screen.findByText('Waitlist #2')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Leave waitlist' })).toBeTruthy();
    expect(screen.getByText(/class cancelled by the gym/)).toBeTruthy();
  });
});

/* ─────────────── coach ─────────────── */

describe('coach: my classes', () => {
  it('outside a gym: an explanation, not an error', async () => {
    serve({ 'GET /classes/trainer/sessions': () => { throw apiError(404, { error: 'Classes are available at gyms only.', code: 'no_gym' }); } });
    route('/t', '/t', <TrainerClasses />);
    expect(await screen.findByText('Classes are for gyms')).toBeTruthy();
  });

  it('lists my classes and marks attendance from the roster', async () => {
    serve({
      'GET /classes/trainer/sessions': { from: TODAY, to: '2026-12-27', today: TODAY, sessions: [session({ date: TODAY })] },
      'GET /classes/trainer/sessions/cls_1': { session: session({ startsAt: future(20) }), roster: [booking()], waitlist: [], cancelled: [] },
      'POST /classes/trainer/bookings/cbk_1/attendance': { booking: booking({ status: 'NO_SHOW' }), changed: true },
    });
    route('/t', '/t', <TrainerClasses />);
    fireEvent.click(await screen.findByText('Spin 45'));
    fireEvent.click(await screen.findByRole('button', { name: 'Mark Rahul Sharma no-show' }));
    await waitFor(() => expect(bodyOf('POST', '/classes/trainer/bookings/cbk_1/attendance')).toEqual({ status: 'NO_SHOW' }));
  });
});

/* ─────────────── documents: the booking gate ─────────────── */

describe('document settings', () => {
  it('"Must be signed before booking a class" is sent with the settings', () => {
    let f = emptySettings();
    const setF = (next) => { f = next; };
    render(<SettingsFields f={f} setF={setF} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Must be signed before booking a class/ }));
    expect(settingsBody({ ...f, title: 'Waiver' }).requiredForBooking).toBe(true);
    expect(settingsBody({ ...emptySettings(), title: 'Waiver' }).requiredForBooking).toBe(false);
  });
});
