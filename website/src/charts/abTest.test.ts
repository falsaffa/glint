import { describe, expect, test } from 'vitest';

import { canCompare, compare, quantile, ratesIf, score, usersNeeded, type Question, type Sample, type Test } from './abTest';

const sample = (converted: number, users: number): Sample => ({ converted, users });
const asked = (question: Question, more: Partial<Test> = {}): Test => ({
  question,
  margin: 0.01,
  confidence: 0.95,
  comparisons: 1,
  power: 0.8,
  detect: null,
  ...more,
});

/** Always the same numbers, so a test never fails by chance. */
function randomizer(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  /** How many of some users convert at a rate, from a normal curve, which is close enough for thousands. */
  return (users: number, rate: number): Sample => {
    const normal = Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
    const converted = Math.round(users * rate + normal * Math.sqrt(users * rate * (1 - rate)));
    return { users, converted: Math.min(users, Math.max(0, converted)) };
  };
}

describe('the normal distribution', () => {
  test('matches published values', () => {
    for (const [share, value] of [
      [0.5, 0],
      [0.8, 0.841621],
      [0.95, 1.644854],
      [0.975, 1.959964],
      [0.995, 2.575829],
      [0.9995, 3.290527],
      [0.025, -1.959964],
    ] as const) {
      expect(quantile(share)).toBeCloseTo(value, 5);
    }
  });
});

describe('the score test', () => {
  test('is the usual two-proportion z-test when there is no margin', () => {
    for (const [a, b] of [
      [sample(645, 5000), sample(525, 5000)],
      [sample(12, 80), sample(5, 95)],
      [sample(0, 50), sample(9, 60)],
    ] as const) {
      const pooled = (a.converted + b.converted) / (a.users + b.users);
      const error = Math.sqrt(pooled * (1 - pooled) * (1 / a.users + 1 / b.users));
      expect(score(a, b, 0)).toBeCloseTo((a.converted / a.users - b.converted / b.users) / error, 10);
    }
  });

  test('finds the rates that fit best, as a search through every rate does', () => {
    for (const [a, b] of [
      [sample(12, 80), sample(5, 95)],
      [sample(3, 50), sample(9, 60)],
    ] as const) {
      for (const truth of [-0.3, -0.05, 0.01, 0.1, 0.4]) {
        let best = { fit: -Infinity, rate: 0 };
        for (let rate = 0.0001; rate < 1; rate += 0.0001) {
          const other = rate + truth;
          if (other > 0 && other < 1) {
            const fit =
              a.converted * Math.log(other) +
              (a.users - a.converted) * Math.log(1 - other) +
              b.converted * Math.log(rate) +
              (b.users - b.converted) * Math.log(1 - rate);
            best = fit > best.fit ? { fit, rate } : best;
          }
        }
        const [, rate] = ratesIf(truth, a.converted / a.users, b.converted / b.users, b.users / a.users);
        expect(rate).toBeCloseTo(best.rate, 3);
      }
    }
  });

  test('calls a difference that is not there significant about 5% of the time at 95%', () => {
    const draw = randomizer(1);
    const runs = 10_000;
    let alarms = 0;
    for (let i = 0; i < runs; i++) {
      alarms += Number(Math.abs(score(draw(5000, 0.1), draw(5000, 0.1), 0)) > quantile(0.975));
    }
    expect(alarms / runs).toBeGreaterThan(0.043);
    expect(alarms / runs).toBeLessThan(0.057);
  });
});

describe('comparing with control', () => {
  const control = sample(652, 6210);
  const winner = sample(779, 6184);
  const close = sample(694, 6235);

  test('tells a real difference from one that could be chance', () => {
    const shown = compare(winner, control, asked('different'));
    expect(shown.outcome).toBe('shown');
    expect(shown.difference).toBeCloseTo(0.021, 3);
    expect(shown.needed).toBeNull();
    const open = compare(close, control, asked('different'));
    expect(open.outcome).toBe('open');
    expect(open.low).toBeLessThan(0);
    expect(open.high).toBeGreaterThan(0);
  });

  test('asks each question in its own way', () => {
    const outcomes = (variant: Sample, more?: Partial<Test>) =>
      (['different', 'higher', 'lower', 'higher-by', 'lower-by', 'not-lower', 'not-higher', 'same'] as const).map(
        (question) => compare(variant, control, asked(question, more)).outcome,
      );
    expect(outcomes(winner)).toEqual(['shown', 'shown', 'opposite', 'shown', 'opposite', 'shown', 'opposite', 'opposite']);
    expect(outcomes(close)).toEqual(['open', 'open', 'open', 'open', 'opposite', 'shown', 'open', 'open']);
    const alike = sample(8420, 9087);
    expect(compare(alike, sample(8463, 9120), asked('same')).outcome).toBe('shown');
  });

  test('looks the same way up and down', () => {
    // Counting who didn't convert turns every difference around.
    const others = ({ users, converted }: Sample): Sample => ({ users, converted: users - converted });
    const draw = randomizer(5);
    for (let i = 0; i < 200; i++) {
      const [a, b] = [draw(900, 0.13), draw(1000, 0.11)];
      for (const [up, down] of [['higher', 'lower'], ['higher-by', 'lower-by'], ['not-lower', 'not-higher']] as const) {
        const [one, other] = [compare(a, b, asked(up)), compare(others(a), others(b), asked(down))];
        expect(other.outcome).toBe(one.outcome);
        expect(other.low).toBeCloseTo(-one.high, 6);
        expect(other.needed?.control ?? 0).toBeCloseTo(one.needed?.control ?? 0, -1);
      }
    }
  });

  test('never disagrees with its own range', () => {
    const draw = randomizer(2);
    for (let i = 0; i < 300; i++) {
      const [a, b] = [draw(800, 0.14), draw(1100, 0.1)];
      const two = compare(a, b, asked('different'));
      expect(two.outcome === 'shown').toBe(two.low > 0 || two.high < 0);
      expect(two.low).toBeLessThanOrEqual(two.difference);
      expect(two.high).toBeGreaterThanOrEqual(two.difference);
      const least = compare(a, b, asked('higher-by'));
      expect(least.outcome === 'shown').toBe(least.low > 0.01);
      const same = compare(a, b, asked('same'));
      expect(same.outcome === 'shown').toBe(same.low > -0.01 && same.high < 0.01);
    }
  });

  test('is harder to pass with more confidence, or more variants', () => {
    const borderline = sample(720, 6184);
    expect(compare(borderline, control, asked('different', { confidence: 0.9 })).outcome).toBe('shown');
    expect(compare(borderline, control, asked('different', { confidence: 0.99 })).outcome).toBe('open');
    const width = (comparisons: number) => {
      const { low, high } = compare(borderline, control, asked('different', { comparisons }));
      return high - low;
    };
    expect(width(3)).toBeGreaterThan(width(1));
  });

  test('leaves one end of a one-sided range open', () => {
    expect(compare(close, control, asked('higher')).high).toBe(Infinity);
    expect(compare(close, control, asked('lower')).low).toBe(-Infinity);
    expect(compare(close, control, asked('not-lower')).high).toBe(Infinity);
    expect(compare(close, control, asked('not-higher', { margin: 0.03 })).low).toBe(-Infinity);
    // When it shows the opposite, the other end is the one that says so.
    const opposite = compare(winner, control, asked('lower'));
    expect(opposite.low).toBeGreaterThan(0);
    expect(opposite.high).toBe(Infinity);
  });

  test('knows when there are too few to compare', () => {
    expect(canCompare(sample(5, 100), sample(5, 100))).toBe(true);
    expect(canCompare(sample(4, 100), sample(5, 100))).toBe(false);
    expect(canCompare(sample(99, 100), sample(97, 100))).toBe(false);
    expect(canCompare(sample(0, 0), sample(50, 100))).toBe(false);
    // None at all is still a result when plenty were expected.
    expect(canCompare(sample(0, 5000), sample(60, 5000))).toBe(true);
  });
});

describe('users needed', () => {
  test('matches a published sample size', () => {
    // Fleiss, for 10% against 15%, at 95% two-sided and an 80% chance: 686 in each group.
    const each = usersNeeded({ base: 0.1, truth: 0.05, line: 0, share: 1, z: quantile(0.975), zPower: quantile(0.8) });
    expect(Math.ceil(each)).toBe(686);
  });

  test.each([
    ['a difference', { truth: 0.012, line: 0, share: 1, z: quantile(0.975) }],
    ['a difference, with half as many in the variant', { truth: 0.012, line: 0, share: 0.5, z: quantile(0.975) }],
    ['not being lower', { truth: 0, line: -0.01, share: 1, z: quantile(0.95) }],
  ])('gives the chance it promises of showing %s', (_name, plan) => {
    const users = Math.ceil(usersNeeded({ base: 0.105, zPower: quantile(0.8), ...plan }));
    const draw = randomizer(3);
    const runs = 10_000;
    let shown = 0;
    for (let i = 0; i < runs; i++) {
      const variant = draw(Math.round(users * plan.share), 0.105 + plan.truth);
      shown += Number(score(variant, draw(users, 0.105), plan.line) > plan.z);
    }
    expect(shown / runs).toBeGreaterThan(0.785);
    expect(shown / runs).toBeLessThan(0.815);
  });

  test('come from the difference so far, or from the smallest that matters', () => {
    const [variant, control] = [sample(694, 6235), sample(652, 6210)];
    const soFar = compare(variant, control, asked('different')).needed!;
    expect(soFar.truth).toBeCloseTo(0.0063, 4);
    const chosen = compare(variant, control, asked('different', { detect: 0.01 })).needed!;
    expect(chosen.truth).toBe(0.01);
    expect(chosen.control).toBeLessThan(soFar.control);
    // A variant that gets half as many users goes on getting half as many.
    const uneven = compare(sample(347, 3118), control, asked('different')).needed!;
    expect(uneven.variant / uneven.control).toBeCloseTo(3118 / 6210, 3);
  });

  test('are left out when more users would not help', () => {
    const same = compare(sample(650, 6200), sample(650, 6200), asked('different'));
    expect(same).toMatchObject({ outcome: 'open', difference: 0, needed: null });
    // Slightly lower so far, when the question is whether it's higher.
    expect(compare(sample(640, 6200), sample(650, 6200), asked('higher')).needed).toBeNull();
    // Enough users already to have seen a difference that large.
    expect(compare(sample(655, 6200), sample(650, 6200), asked('different', { detect: 0.05 })).needed).toBeNull();
  });
});
