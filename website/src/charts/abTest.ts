/*
 * The statistics of an A/B test: whether a variant's rate differs from
 * control's, by how much, and how many more users it takes to tell.
 *
 * Everything comes from one test, the score test for the difference between two
 * proportions (Farrington and Manning, 1990). With no margin it's the usual
 * two-proportion z-test. The likely range is every difference that the test
 * doesn't rule out, so a result and its range never disagree.
 */

export type Question = 'different' | 'higher' | 'lower' | 'better-by' | 'not-worse' | 'same';

/** How many people a group has, and how many of them converted. */
export interface Sample {
  users: number;
  converted: number;
}

export interface Test {
  question: Question;
  /** A share, such as 0.01 for one point. Only for the questions that have one. */
  margin: number;
  /** A share, such as 0.95. */
  confidence: number;
  /** How many variants the allowed error is shared among. */
  comparisons: number;
  /** Whether a lower rate is the better one. */
  lowerIsBetter: boolean;
  /** The chance of detecting a difference that the users needed are for. */
  power: number;
  /** The smallest difference that matters, as a share. Null for the difference so far. */
  detect: number | null;
}

export interface Comparison {
  /** "shown" if what the test asks is true, "opposite" if that's ruled out, and "open" if it could be either. */
  outcome: 'shown' | 'opposite' | 'open';
  /** The variant's rate less control's. */
  difference: number;
  /** The likely range of the true difference. A one-sided test leaves one end open, at infinity. */
  low: number;
  high: number;
  /** More users needed to tell if `truth` is the true difference, or null if they wouldn't help. */
  needed: { control: number; variant: number; truth: number } | null;
}

/** Fewer than this many conversions expected in a group, or this many without, is too few for the test to hold. */
const fewestExpected = 5;

/** Whether two groups are large enough to compare. */
export function canCompare(a: Sample, b: Sample): boolean {
  const rate = (a.converted + b.converted) / (a.users + b.users);
  const smaller = Math.min(a.users, b.users);
  return smaller > 0 && smaller * Math.min(rate, 1 - rate) >= fewestExpected;
}

export function compare(variant: Sample, control: Sample, test: Test): Comparison {
  const { question, margin, lowerIsBetter } = test;
  const difference = variant.converted / variant.users - control.converted / control.users;
  const error = (1 - test.confidence) / test.comparisons;
  const z = quantile(1 - (question === 'different' ? error / 2 : error));
  const low = limit(variant, control, z);
  const high = limit(variant, control, -z);

  // Margins count in the better direction, whichever that is.
  const [worst, best] = lowerIsBetter ? [-high, -low] : [low, high];
  const [shown, opposite] = {
    different: [low > 0 || high < 0, false],
    higher: [low > 0, high < 0],
    lower: [high < 0, low > 0],
    'better-by': [worst > margin, best < margin],
    'not-worse': [worst > -margin, best < -margin],
    same: [low > -margin && high < margin, low > margin || high < -margin],
  }[question] as [boolean, boolean];

  const outcome = shown ? 'shown' : opposite ? 'opposite' : 'open';
  // A one-sided test only has the end its result rests on.
  const hopesHigher = question === 'higher' || (isOneWay(question) && !lowerIsBetter);
  const hopesLower = question === 'lower' || (isOneWay(question) && lowerIsBetter);
  const flipped = outcome === 'opposite';
  return {
    outcome,
    difference,
    low: (flipped ? hopesHigher : hopesLower) ? -Infinity : low,
    high: (flipped ? hopesLower : hopesHigher) ? Infinity : high,
    needed: outcome === 'open' ? moreUsers(variant, control, difference, z, test) : null,
  };
}

/** Whether a question has a margin on one side only, which is the better or worse one. */
const isOneWay = (question: Question) => question === 'better-by' || question === 'not-worse';

function moreUsers(variant: Sample, control: Sample, difference: number, z: number, test: Test): Comparison['needed'] {
  const { question, margin, lowerIsBetter, detect } = test;
  const better = lowerIsBetter ? -1 : 1;
  let truth: number;
  let line = 0;
  let zPower = quantile(test.power);
  switch (question) {
    case 'different':
      truth = detect === null ? difference : difference < 0 ? -detect : detect;
      break;
    case 'higher':
      truth = detect ?? difference;
      break;
    case 'lower':
      truth = detect === null ? difference : -detect;
      break;
    case 'better-by':
      line = better * margin;
      truth = detect === null ? difference : line + better * detect;
      break;
    case 'not-worse':
      // These two ask for users enough to show it if there's truly no difference.
      line = -better * margin;
      truth = 0;
      break;
    case 'same':
      line = margin;
      truth = 0;
      // It has to clear both ends, so each gets half of the chance of missing.
      zPower = quantile(1 - (1 - test.power) / 2);
      break;
  }
  const gap = truth - line;
  const goesTheOtherWay =
    (question === 'higher' && gap < 0) || (question === 'lower' && gap > 0) || (question === 'better-by' && better * gap < 0);
  if (Math.abs(gap) < 1e-9 || goesTheOtherWay) {
    return null;
  }
  const base = control.converted / control.users;
  const share = variant.users / control.users;
  const total = usersNeeded({ base, truth, line, share, z, zPower });
  const more = Math.ceil(total) - control.users;
  return more > 0 ? { control: more, variant: Math.ceil(more * share), truth } : null;
}

/**
 * How many users control needs for a test to detect a true difference, when the
 * variant has `share` as many. `line` is the difference the test has to rule out.
 */
export function usersNeeded(plan: {
  base: number;
  truth: number;
  line: number;
  share: number;
  z: number;
  zPower: number;
}): number {
  const { base, truth, line, share, z, zPower } = plan;
  const rate = Math.min(1, Math.max(0, base + truth));
  const [a, b] = ratesIf(line, rate, base, 1 / share);
  const spread = (variant: number, control: number) => Math.sqrt(variance(variant) / share + variance(control));
  return ((z * spread(a, b) + zPower * spread(rate, base)) / (truth - line)) ** 2;
}

const variance = (rate: number) => rate * (1 - rate);

/** How many standard errors the measured difference is above some true difference. */
export function score(variant: Sample, control: Sample, truth: number): number {
  const a = variant.converted / variant.users;
  const b = control.converted / control.users;
  const [rateA, rateB] = ratesIf(truth, a, b, control.users / variant.users);
  const error = Math.sqrt(variance(rateA) / variant.users + variance(rateB) / control.users);
  const gap = a - b - truth;
  return error < 1e-12 ? (Math.abs(gap) < 1e-12 ? 0 : Math.sign(gap) * Infinity) : gap / error;
}

/** The true difference that's exactly so many standard errors from the measured one. */
function limit(variant: Sample, control: Sample, z: number): number {
  let low = -1;
  let high = 1;
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2;
    if (score(variant, control, middle) > z) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

/**
 * The two rates that fit what was measured best, if their true difference were
 * `truth`. This is the solution of a cubic equation, from Farrington and Manning.
 * `ratio` is control's users over the variant's.
 */
export function ratesIf(truth: number, a: number, b: number, ratio: number): [number, number] {
  const cubed = 1 + ratio;
  const squared = -(1 + ratio + a + ratio * b + truth * (ratio + 2));
  const linear = truth ** 2 + truth * (2 * a + ratio + 1) + a + ratio * b;
  const constant = -a * truth * (1 + truth);
  const shift = squared / (3 * cubed);
  const v = shift ** 3 - (squared * linear) / (6 * cubed ** 2) + constant / (2 * cubed);
  const u = Math.sign(v || 1) * Math.sqrt(Math.max(0, shift ** 2 - linear / (3 * cubed)));
  const angle = u === 0 ? Math.PI / 3 : (Math.PI + Math.acos(clamp(v / u ** 3, -1, 1))) / 3;
  const rate = clamp(2 * u * Math.cos(angle) - shift, Math.max(0, truth), Math.min(1, 1 + truth));
  return [rate, rate - truth];
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The value that a given share of a normal distribution is below, such as 1.96 for 0.975. */
export function quantile(share: number): number {
  let low = -10;
  let high = 10;
  for (let i = 0; i < 60; i++) {
    const middle = (low + high) / 2;
    if (shareBelow(middle) < share) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return (low + high) / 2;
}

function shareBelow(value: number): number {
  const x = Math.abs(value) / Math.SQRT2;
  let outside: number;
  if (x < 2.5) {
    // A series that settles quickly near the middle.
    let term = x;
    let sum = x;
    for (let n = 1; n < 100; n++) {
      term *= -(x * x) / n;
      sum += term / (2 * n + 1);
    }
    outside = 1 - (2 / Math.sqrt(Math.PI)) * sum;
  } else {
    // A continued fraction, exact far from it.
    let fraction = 0;
    for (let n = 60; n > 0; n--) {
      fraction = n / 2 / (x + fraction);
    }
    outside = Math.exp(-x * x) / Math.sqrt(Math.PI) / (x + fraction);
  }
  return value > 0 ? 1 - outside / 2 : outside / 2;
}
