/** The owner's Biometric access page. Everything is in BiometricAccess.jsx,
 *  which the Manager Portal shares. Owner-only in the router. */
import BiometricAccess from '../../components/access/BiometricAccess.jsx';

export default function AccessControl() {
  return <BiometricAccess isOwner />;
}
