/** Biometric access in the Manager Portal: the owner's own page, showing only
 *  what this person has been allowed to do. */
import BiometricAccess from '../../components/access/BiometricAccess.jsx';
import { usePortal } from './portal.jsx';

export default function Biometric() {
  return <BiometricAccess isOwner={usePortal().isOwner} />;
}
