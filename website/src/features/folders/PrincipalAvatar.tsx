import { Avatar } from '@mantine/core';

import type { Principal } from './sharing';

interface Props {
  principal: Principal;
  size?: number;
}

/**
 * A user's initials, as in the header's account menu, or two people for a
 * group. The colour comes from the name, so each one keeps its own. It's
 * hidden from screen readers, since the name is always beside it.
 */
export function PrincipalAvatar({ principal, size = 32 }: Props) {
  const name = principal.name || principal.email || '?';
  if (principal.kind === 'user') {
    return <Avatar name={name} color="initials" size={size} aria-hidden />;
  }
  return (
    <Avatar name={name} color="initials" size={size} aria-hidden>
      <People size={Math.round(size * 0.6)} />
    </Avatar>
  );
}

/** Two people, one in front of the other, drawn in the avatar's text colour. */
function People({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5" />
      <path d="M15.5 4.8a3.5 3.5 0 0 1 0 6.4" />
      <path d="M18 13.9c2.1.9 3.5 3.1 3.5 6.1" />
    </svg>
  );
}
