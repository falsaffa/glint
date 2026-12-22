import { useAppSelector } from '../../store';

/** Whether the signed-in user is an Admin, who alone sees Settings and manages connections. */
export function useIsAdmin() {
  return useAppSelector((state) => state.session.phase === 'signedIn' && state.session.user.role === 'admin');
}
