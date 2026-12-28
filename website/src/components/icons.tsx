import type { ReactNode, SVGProps } from 'react';

/*
 * A few small icons, drawn here rather than taken from an icon library. They
 * take the text color, and are hidden from screen readers, since the text
 * beside them says the same.
 */

type IconProps = Omit<SVGProps<SVGSVGElement>, 'children'> & { size?: number };

function Icon({ size = 16, children, ...props }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable={false}
      {...props}
    >
      {children}
    </svg>
  );
}

/** A triangle with an exclamation mark, for a warning. */
export function WarningIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 4L2.5 20h19zM12 10v4M12 17v.01" />
    </Icon>
  );
}

/** An x in an octagon, for an error. */
export function ErrorIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.25 3h7.5L21 8.25v7.5L15.75 21h-7.5L3 15.75v-7.5zM9.25 9.25l5.5 5.5M14.75 9.25l-5.5 5.5" />
    </Icon>
  );
}

/** A check in a circle, for a success. */
export function SuccessIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx={12} cy={12} r={9} />
      <path d="M8 12.5l2.75 2.75L16 9.5" />
    </Icon>
  );
}

/** An i in a circle, for an explanation. */
export function InfoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx={12} cy={12} r={9} />
      <path d="M12 11v5M12 8v.01" />
    </Icon>
  );
}

/** A plus over a minus, for the positive and negative colors. */
export function PlusMinusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 4v10M7 9h10M7 20h10" />
    </Icon>
  );
}

/** A box with a plus beside it, for putting something beside another. */
export function AddBesideIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="5" width="10" height="14" rx="2" />
      <path d="M18 9v6M15 12h6" />
    </Icon>
  );
}

/** An open book, for context: what the organization's words mean. */
export function ContextIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 6.5C10 5 7 4.5 3.5 5v13.5C7 18 10 18.5 12 20c2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5V20" />
    </Icon>
  );
}

export function FolderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </Icon>
  );
}

/** A folder with a plus in it, for making one. */
export function NewFolderIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <path d="M12 10.25v5.5M9.25 13h5.5" />
    </Icon>
  );
}

export function PlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  );
}

export function MinusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 12h14" />
    </Icon>
  );
}

/** Bars with a line across them, for a bar and line chart. */
export function BarLineChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 20h16" />
      <path d="M7 20v-6M12 20v-9M17 20v-4" />
      <path d="M5 11l5-4 4 3 5-5" />
    </Icon>
  );
}

export function PieChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3a9 9 0 1 0 9 9h-9z" />
      <path d="M15 3.5A9 9 0 0 1 20.5 9H15z" />
    </Icon>
  );
}

/** A box split into tiles, for a treemap. */
export function TreemapChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M12 3v18M12 12h9M16.5 12v9" />
    </Icon>
  );
}

/** Dots above an axis, for a scatter plot. */
export function ScatterChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4v16h16" />
      <circle cx="9" cy="14" r="1.5" />
      <circle cx="13" cy="9" r="1.5" />
      <circle cx="17" cy="12" r="1.5" />
      <circle cx="16" cy="6" r="1.5" />
    </Icon>
  );
}

/** Bars that rise to the middle and fall away, for a distribution. */
export function DistributionChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 21h18M5 21v-3M8.5 21v-9M12 21V4M15.5 21v-7M19 21v-4" />
    </Icon>
  );
}

/** Bars that narrow from the top, for a funnel. */
export function FunnelChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 5h18M6 10h12M9 15h6M11 20h2" />
    </Icon>
  );
}

/** Two pairs of bars, with a check by the winner, for an A/B test. */
export function AbTestChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 21h18M6 21V9M10 21v-8M15 21v-6M19 21V11M14 5l2.5 2.5L21 3" />
    </Icon>
  );
}

/** A grid of cells, some filled, for a matrix. */
export function MatrixChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 9h18M9 3v18" />
      <rect x="12" y="12" width="6" height="6" rx="1" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** A number sign, for a chart of one number. */
export function NumberChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 9h15M4 15h15M10.5 4L8.5 20M15.5 4l-2 16" />
    </Icon>
  );
}

/** Rows under a heading, for a table. */
export function TableChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M3 14h18M10 9v11" />
    </Icon>
  );
}

export function ArrowLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19 12H5M11 6l-6 6 6 6" />
    </Icon>
  );
}

export function ArrowUpIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </Icon>
  );
}

export function ArrowDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </Icon>
  );
}

/** A chart of a type this release doesn't know. */
export function ChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7 15l3-3 3 2 4-5" />
    </Icon>
  );
}

/** Boxes of different sizes, for a dashboard. */
export function DashboardIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="3" width="10" height="8" rx="1" />
      <rect x="15" y="3" width="6" height="8" rx="1" />
      <rect x="3" y="13" width="6" height="8" rx="1" />
      <rect x="11" y="13" width="10" height="8" rx="1" />
    </Icon>
  );
}

/** A page with lines of text: a document. */
export function DocumentIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </Icon>
  );
}

export function PencilIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </Icon>
  );
}

/** Two overlapping pages, for a copy. */
export function DuplicateIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </Icon>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7h16" />
      <path d="M10 11v6M14 11v6" />
      <path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12" />
      <path d="M9 7V4h6v3" />
    </Icon>
  );
}

/** A table in a database's schema: a grid with a header row. */
export function TableIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 10h18M9 10v10M15 10v10" />
    </Icon>
  );
}

/** A view in a database's schema: an eye. */
export function ViewIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
      <circle cx="12" cy="12" r="2.5" />
    </Icon>
  );
}

/** A column of a table: one column of a grid, filled in. */
export function ColumnIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <rect x="9" y="4" width="6" height="16" fill="currentColor" stroke="none" opacity={0.35} />
    </Icon>
  );
}

/** A column in a table's primary key. */
export function KeyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="15" r="4" />
      <path d="M10.8 12.2 20 3M16 7l3 3M14 9l2 2" />
    </Icon>
  );
}

/** A magnifying glass, for searching. */
export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </Icon>
  );
}

/** Two chevrons pointing together, for closing everything that's open. */
export function CollapseAllIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m7 4 5 5 5-5M7 20l5-5 5 5" />
    </Icon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m5 13 4.5 4.5L19 7" />
    </Icon>
  );
}

/** A ribbon, filled in for something that's bookmarked. */
export function BookmarkIcon({ filled = false, ...props }: IconProps & { filled?: boolean }) {
  return (
    <Icon {...props}>
      <path d="M6 5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4.5L6 21z" fill={filled ? 'currentColor' : 'none'} />
    </Icon>
  );
}

/** Two columns of dots, for a handle that drags. */
export function GripIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 5h.01M9 12h.01M9 19h.01M15 5h.01M15 12h.01M15 19h.01" strokeWidth={3} />
    </Icon>
  );
}

/** A cog, for the settings of one thing. */
export function CogIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M10.3 3.5h3.4l.5 2.6 1.6.9 2.5-.9 1.7 2.9-2 1.8v2.4l2 1.8-1.7 2.9-2.5-.9-1.6.9-.5 2.6h-3.4l-.5-2.6-1.6-.9-2.5.9L4 15l2-1.8v-2.4L4 9l1.7-2.9 2.5.9 1.6-.9z" />
    </Icon>
  );
}

/** An arrow going round, for getting the latest. */
export function RefreshIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M20 12a8 8 0 1 1-2.6-5.9L20 8.5" />
      <path d="M20 4v4.5h-4.5" />
    </Icon>
  );
}

/** One dot joined to two others, for sharing something. */
export function ShareIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6" cy="12" r="2.75" />
      <circle cx="17.5" cy="5.5" r="2.75" />
      <circle cx="17.5" cy="18.5" r="2.75" />
      <path d="M8.4 10.6l6.7-3.7M8.4 13.4l6.7 3.7" />
    </Icon>
  );
}

/** Two people, for what's shared with the user. */
export function SharedIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5" />
      <path d="M15.5 4.8a3.5 3.5 0 0 1 0 6.4M18 13.9c2.1.9 3.5 3.2 3.5 6.1" />
    </Icon>
  );
}

/** One person, for a user. */
export function PersonIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5.5 20c0-3.6 2.9-6.5 6.5-6.5s6.5 2.9 6.5 6.5" />
    </Icon>
  );
}

/** A bell, for notifications. */
export function BellIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9z" />
      <path d="M10 20.5a2.3 2.3 0 0 0 4 0" />
    </Icon>
  );
}

/** A clock turned back, for the audit log. */
export function HistoryIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 12a8 8 0 1 0 2.6-5.9L4 8.5" />
      <path d="M4 4v4.5h4.5M12 8v4.5l3 1.8" />
    </Icon>
  );
}

/** An envelope, for email. */
export function EmailIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x={3} y={5} width={18} height={14} rx={2} />
      <path d="M3.5 7l8.5 6 8.5-6" />
    </Icon>
  );
}

/** An arrow leaving a box, for a link that opens elsewhere. */
export function OpenIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />
    </Icon>
  );
}

/** Corners pointing out, to fill the screen. */
export function ExpandIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6" />
    </Icon>
  );
}

/** Corners pointing in, to go back. */
export function ShrinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19 10h-5V5M5 14h5v5M14 10l6-6M10 14l-6 6" />
    </Icon>
  );
}

/** Two links of a chain, for a link. */
export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
    </Icon>
  );
}

/** A capital T, for a figure's caption: filled in while it has one. Drawn as a shape, so a toggle can outline it. */
export function CaptionIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 4.5h14v4h-5V20h-4V8.5H5z" fill="currentColor" />
    </Icon>
  );
}
