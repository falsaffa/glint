import type { ComponentType } from 'react';

import { ChartIcon, ContextIcon, DashboardIcon, EmailIcon, FolderIcon, HistoryIcon, PersonIcon, SharedIcon } from '../../components/icons';
import type { NotificationTarget } from './notificationsSlice';

const pages: Record<NotificationTarget['kind'], { icon: ComponentType; path: string; all: string }> = {
  user: { icon: PersonIcon, path: '/settings/users', all: '/settings/users' },
  group: { icon: SharedIcon, path: '/settings/groups', all: '/settings/groups' },
  chart: { icon: ChartIcon, path: '/charts', all: '/browse' },
  dashboard: { icon: DashboardIcon, path: '/dashboards', all: '/browse' },
  folder: { icon: FolderIcon, path: '/browse', all: '/browse' },
  context: { icon: ContextIcon, path: '/context', all: '/context' },
  suggestion: { icon: ContextIcon, path: '/context/suggestions', all: '/context' },
  auditLog: { icon: HistoryIcon, path: '/settings/audit-log', all: '/settings/audit-log' },
  email: { icon: EmailIcon, path: '/settings/email', all: '/settings/email' },
};

export const notificationIcon = ({ kind }: NotificationTarget) => pages[kind].icon;

/** The page a notification leads to: what it's about, or the list it would be in if it's gone. */
export const notificationPath = ({ kind, id }: NotificationTarget) =>
  id ? `${pages[kind].path}/${id}` : pages[kind].all;

/** How long ago something happened, such as "5 min ago", or its date once that's clearer. */
export function timeAgo(at: number, now: number) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) {
    return 'Just now';
  }
  if (minutes < 60) {
    return `${minutes} min ago`;
  }
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (at >= midnight.getTime()) {
    return `${Math.floor(minutes / 60)} hr ago`;
  }
  midnight.setDate(midnight.getDate() - 1);
  if (at >= midnight.getTime()) {
    return 'Yesterday';
  }
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
  });
}
