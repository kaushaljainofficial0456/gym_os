/** Loaded when someone shares, so the Workout page does not carry the
 *  Community page's parts and stylesheet. */
import { Suspense, lazy } from 'react';

const ShareTo = lazy(() => import('../ShareTo.jsx'));

export default function ShareToCommunitiesSheet(props) {
  return <Suspense fallback={null}><ShareTo {...props} /></Suspense>;
}
