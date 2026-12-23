/**
 * THE MANAGER PORTAL'S PAGES, behind one lazy module.
 *
 * App.jsx mounts this at /manager/* (after its sign-in and role checks).
 * Listing the portal's sixteen pages in App.jsx put sixteen lazy stubs and
 * their routes into the first download of every visitor -- members
 * included -- and tipped it over its size budget. Here they load only for
 * the front desk. Paths are unchanged: /manager, /manager/members/:id, …
 */
import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from '../../components/ErrorBoundary.jsx';
import { Spinner } from '../../components/UI.jsx';
import ManagerLayout from './ManagerLayout.jsx';
import { warmAll } from '../../warmTabs.js';

const Dashboard = lazy(() => import('./Dashboard.jsx'));
const loadMembers = () => import('./Members.jsx');
const Members = lazy(loadMembers);
const MemberNew = lazy(() => import('./MemberNew.jsx'));
const loadMemberDetail = () => import('./MemberDetail.jsx');
const MemberDetail = lazy(loadMemberDetail);
const Plans = lazy(() => import('./Plans.jsx'));
const Payments = lazy(() => import('./Payments.jsx'));
const Reports = lazy(() => import('./Reports.jsx'));
const Staff = lazy(() => import('./Staff.jsx'));
const Settings = lazy(() => import('./Settings.jsx'));
const loadToday = () => import('./Today.jsx');
const Today = lazy(loadToday);
const loadCheckIn = () => import('./CheckIn.jsx');
const CheckIn = lazy(loadCheckIn);
const Leads = lazy(() => import('./Leads.jsx'));
const ImportMembers = lazy(() => import('./ImportMembers.jsx'));
const Onboarding = lazy(() => import('./Onboarding.jsx'));
const Setup = lazy(() => import('./Setup.jsx'));
const Biometric = lazy(() => import('./Biometric.jsx'));
const More = lazy(() => import('./More.jsx'));

// Inside the portal's shell the wait is a spinner in the content area.
const fallback = <div className="py-20 grid place-items-center"><Spinner /></div>;
const page = (El) => <ErrorBoundary><Suspense fallback={fallback}><El /></Suspense></ErrorBoundary>;

export default function ManagerRoutes() {
  // What a front desk opens all day, fetched while the first screen sits idle.
  useEffect(() => warmAll([loadToday, loadMembers, loadMemberDetail, loadCheckIn], { delay: 3000 }), []);
  return (
    <Routes>
      <Route element={<ManagerLayout />}>
        <Route index element={page(Dashboard)} />
        <Route path="today" element={page(Today)} />
        <Route path="checkin" element={page(CheckIn)} />
        <Route path="leads" element={page(Leads)} />
        <Route path="members" element={page(Members)} />
        <Route path="members/new" element={page(MemberNew)} />
        <Route path="members/import" element={page(ImportMembers)} />
        <Route path="members/onboarding" element={page(Onboarding)} />
        <Route path="setup" element={page(Setup)} />
        <Route path="members/:id" element={page(MemberDetail)} />
        <Route path="plans" element={page(Plans)} />
        <Route path="payments" element={page(Payments)} />
        <Route path="reports" element={page(Reports)} />
        <Route path="staff" element={page(Staff)} />
        <Route path="settings" element={page(Settings)} />
        <Route path="biometric" element={page(Biometric)} />
        <Route path="more" element={page(More)} />
        <Route path="*" element={<Navigate to="/manager" replace />} />
      </Route>
    </Routes>
  );
}
