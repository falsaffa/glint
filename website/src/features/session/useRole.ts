import { useAppSelector } from '../../store';
import type { UserRole } from './sessionSlice';

/** The signed-in user's role, or null before they're signed in. */
export function useRole(): UserRole | null {
  return useAppSelector((state) => (state.session.phase === 'signedIn' ? state.session.user.role : null));
}
