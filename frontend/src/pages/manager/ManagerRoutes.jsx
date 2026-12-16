/**
 * THE MANAGER PORTAL'S PAGES, behind one lazy module.
 *
 * App.jsx mounts this at /manager/* (after its sign-in and role checks).
 * Listing the portal's sixteen pages in App.jsx put sixteen lazy stubs and
 * their routes into the first download of every visitor -- members
 * included -- and tipped it over its size budget. Here they load only for
 * the front desk. Paths are unchanged: /manager, /manager/members/:id, …
 */
import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from '../../components/ErrorBoundary.jsx';
import { Spinner } from '../../components/UI.jsx';
import ManagerLayout from './ManagerLayout.jsx';

const Dashboard = lazy(() => import('./Dashboard.jsx'));
const Members = lazy(() => import('./Members.jsx'));
const MemberNew = lazy(() => import('./MemberNew.jsx'));
const MemberDetail = lazy(() => import('./MemberDetail.jsx'));
const Plans = lazy(() => import('./Plans.jsx'));
const Payments = lazy(() => import('./Payments.jsx'));
const Reports = lazy(() => import('./Reports.jsx'));
const Staff = lazy(() => import('./Staff.jsx'));
const Settings = lazy(() => import('./Settings.jsx'));
const Today = lazy(() => import('./Today.jsx'));
const CheckIn = lazy(() => import('./CheckIn.jsx'));
const QrCheckIn = lazy(() => import('./QrCheckIn.jsx'));
const Leads = lazy(() => import('./Leads.jsx'));
const Documents = lazy(() => import('./Documents.jsx'));
const DocumentDetail = lazy(() => import('./DocumentDetail.jsx'));
const Classes = lazy(() => import('./Classes.jsx'));
const ClassSession = lazy(() => import('./ClassSession.jsx'));
const Branches = lazy(() => import('./Branches.jsx'));

// Inside the portal's shell the wait is a spinner in the content area.
const fallback = <div className="py-20 grid place-items-center"><Spinner /></div>;
const page = (El) => <ErrorBoundary><Suspense fallback={fallback}><El /></Suspense></ErrorBoundary>;

export default function ManagerRoutes() {
  return (
    <Routes>
      <Route element={<ManagerLayout />}>
        <Route index element={page(Dashboard)} />
        <Route path="today" element={page(Today)} />
        <Route path="checkin" element={page(CheckIn)} />
        <Route path="checkin/qr" element={page(QrCheckIn)} />
        <Route path="leads" element={page(Leads)} />
        <Route path="members" element={page(Members)} />
        <Route path="members/new" element={page(MemberNew)} />
        <Route path="members/:id" element={page(MemberDetail)} />
        <Route path="documents" element={page(Documents)} />
        <Route path="documents/:id" element={page(DocumentDetail)} />
        <Route path="classes" element={page(Classes)} />
        <Route path="classes/sessions/:id" element={page(ClassSession)} />
        <Route path="plans" element={page(Plans)} />
        <Route path="payments" element={page(Payments)} />
        <Route path="reports" element={page(Reports)} />
        <Route path="branches" element={page(Branches)} />
        <Route path="staff" element={page(Staff)} />
        <Route path="settings" element={page(Settings)} />
        <Route path="*" element={<Navigate to="/manager" replace />} />
      </Route>
    </Routes>
  );
}
