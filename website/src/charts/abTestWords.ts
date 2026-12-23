import { canDetect } from './config';
import type { AbTestGroup, ResolvedAbTest } from './resolve';

/*
 * An A/B test's results in words. They're kept very short, and what they leave
 * out is in the details. A result that isn't significant never says there's no
 * difference, since too few people look the same as no difference. They say
 * higher or lower, and never whether that's good or bad.
 */

const minus = '−';

/** A rate, such as 10.5%. */
export function writeRate(rate: number, decimals: number): string {
  return `${(rate * 100).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}%`;
}

const signed = (value: number, text: string) => (value > 0 ? `+${text}` : value < 0 ? `${minus}${text}` : text);

/** A difference between rates, in points, such as +2.1. */
function writePoints(difference: number, decimals: number): string {
  const text = Math.abs(difference * 100).toLocaleString(undefined, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  return signed(Number((difference * 100).toFixed(decimals)), text);
}

/** How much higher or lower a rate is than control's, such as +20%. From nothing there's no percentage, so it's in points. */
function writeChange(difference: number, base: number, decimals: number): string {
  if (base === 0 && difference !== 0) {
    return `${writePoints(difference, decimals)} points`;
  }
  const change = base === 0 ? 0 : Math.abs((difference / base) * 100);
  const text = change.toLocaleString(undefined, change < 1 ? { maximumSignificantDigits: 1 } : { maximumFractionDigits: 0 });
  return signed(difference, `${text}%`);
}

const number = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 3 });

/** Users needed are an estimate, so they're rounded up to two digits. */
export function roundUp(value: number): number {
  const step = 10 ** Math.max(0, Math.floor(Math.log10(value)) - 1);
  return Math.ceil(value / step) * step;
}

export interface Verdict {
  /** What's sure: higher or lower than control, or that it's within the margin. Or else nothing is. */
  mark: 'higher' | 'lower' | 'within' | 'unclear';
  /** One short line. */
  line: string;
  /** How many more users it takes to tell, if that would help. */
  users: string | null;
  /** The rest, for a tooltip. */
  details: [string, string][];
  /** What to know about the result, for a tooltip. */
  note: string;
}

/** What a variant's result means, or null for control. */
export function verdictOf(chart: ResolvedAbTest, group: AbTestGroup): Verdict | null {
  const { result } = group;
  if (result === null) {
    return null;
  }
  const { goal, test, decimals } = chart;
  const control = chart.groups[0]!;
  const rateOf = ({ shares, counts }: AbTestGroup) =>
    shares[goal] === null ? 'Nobody yet' : `${writeRate(shares[goal]!, decimals)} of ${number(counts[0]!)}`;
  const details: Verdict['details'] = [
    [group.name, rateOf(group)],
    [control.name, rateOf(control)],
  ];
  if (result === 'too-few') {
    return {
      mark: 'unclear',
      line: 'Too few to test',
      users: null,
      details,
      note: 'A test needs about 5 people in each group who did it, and 5 who didn’t.',
    };
  }

  const { outcome, difference, low, high, needed } = result;
  const { question, margin } = test;
  const change = writeChange(difference, control.shares[goal]!, decimals);
  const by = `${number(margin * 100)}+ points`;
  const yet = needed ? ' yet' : '';
  const way = difference > 0 ? ('higher' as const) : ('lower' as const);
  const line = {
    shown: {
      'higher-by': `Higher by ${by}`,
      'lower-by': `Lower by ${by}`,
      'not-lower': `Not lower by ${by}`,
      'not-higher': `Not higher by ${by}`,
      same: 'The same',
    } as Record<string, string>,
    opposite: {
      higher: 'Lower, not higher',
      lower: 'Higher, not lower',
      'higher-by': `Not ${by} higher`,
      'lower-by': `Not ${by} lower`,
      'not-lower': `Lower by ${by}`,
      'not-higher': `Higher by ${by}`,
      same: `${way === 'higher' ? 'Higher' : 'Lower'}, not the same`,
    } as Record<string, string>,
    open: {
      'higher-by': `Not ${by} higher${yet}`,
      'lower-by': `Not ${by} lower${yet}`,
      'not-lower': `Could be ${by} lower`,
      'not-higher': `Could be ${by} higher`,
      same: 'Could differ',
    } as Record<string, string>,
  }[outcome][question];

  const mark: Verdict['mark'] = {
    shown: ['not-lower', 'not-higher', 'same'].includes(question) ? ('within' as const) : way,
    // Not being higher by a margin doesn't say whether it's higher at all.
    opposite: question === 'higher-by' || question === 'lower-by' ? ('unclear' as const) : way,
    open: 'unclear' as const,
  }[outcome];

  const range = !Number.isFinite(high)
    ? `${writePoints(low, decimals)} points or more`
    : !Number.isFinite(low)
      ? `${writePoints(high, decimals)} points or less`
      : `${writePoints(low, decimals)} to ${writePoints(high, decimals)} points`;
  const sides = question === 'different' ? 'two-sided' : question === 'same' ? 'two one-sided tests' : 'one-sided';
  details.push(
    ['Difference', `${writePoints(difference, decimals)} points${control.shares[goal] === 0 ? '' : ` (${change})`}`],
    ['Likely range', range],
    ['Confidence', `${number(test.confidence * 100)}%, ${sides}`],
  );
  if (margin > 0) {
    details.push(['Margin', `${number(margin * 100)} ${margin === 0.01 ? 'point' : 'points'}`]);
  }
  if (test.comparisons > 1) {
    details.push(['Corrected for', `${test.comparisons} variants`]);
  }
  if (needed) {
    const assumed = !canDetect(question);
    details.push([
      'Users needed',
      `${number(test.power * 100)}% chance to ${assumed ? 'show it' : `detect ${writePoints(needed.truth, decimals)} points`}`,
    ]);
  }
  return {
    mark,
    line: line ?? (outcome === 'shown' ? `${change} is significant` : `${change} isn’t significant${yet}`),
    users: needed && writeUsers(needed.control, needed.variant),
    details,
    note: 'Decide how many users to wait for before you look. Stopping at the first significant result makes false alarms likely.',
  };
}

/** Such as 40,000, or 1.1 million, whose zeros would be hard to count. */
const people = (value: number) =>
  value < 1_000_000 ? number(value) : value.toLocaleString(undefined, { notation: 'compact', compactDisplay: 'long', maximumSignificantDigits: 3 });

function writeUsers(control: number, variant: number): string {
  const [a, b] = [roundUp(control), roundUp(variant)];
  const most = Math.max(a, b);
  // Groups of about the same size can share a number.
  return most <= Math.min(a, b) * 1.1
    ? `${people(most)} more ${most === 1 ? 'user' : 'users'} each`
    : `${people(b)} more users, and ${people(a)} in control`;
}
