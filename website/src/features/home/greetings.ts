/** The parts of the day the home page tells apart. */
export type TimeOfDay = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night';

/** Each part of the day, from the hour it starts, on the user's own clock. Before the first, it's still night. */
const starts: [hour: number, time: TimeOfDay][] = [
  [5, 'morning'],
  [12, 'noon'],
  [14, 'afternoon'],
  [18, 'evening'],
  [22, 'night'],
];

export function timeOfDay(now: Date): TimeOfDay {
  return starts.findLast(([hour]) => now.getHours() >= hour)?.[1] ?? 'night';
}

/** "Good night" is for leaving, so night says hello. */
const hellos: Record<TimeOfDay, string> = {
  morning: 'Good morning',
  noon: 'Good afternoon',
  afternoon: 'Good afternoon',
  evening: 'Good evening',
  night: 'Hello',
};

/** Such as "Good morning, Ada", or without a name if there isn't one. */
export function greeting(time: TimeOfDay, name: string): string {
  const first = name.trim().split(/\s+/)[0];
  // Someone whose name isn't known has their email instead.
  return first && !first.includes('@') ? `${hellos[time]}, ${first}` : hellos[time];
}

/**
 * One is shown under the greeting, picked anew on each visit. They fit any
 * business and any day, so they never claim to know anything about the data.
 */
export const sayings: Record<TimeOfDay, string[]> = {
  morning: [
    'Fresh coffee, fresh numbers.',
    'Start with one good question.',
    'What would you like to know first?',
    'Yesterday has a story to tell.',
    'The day is young, and so are the trends.',
    'A quiet hour is a good time for a hard question.',
    'Let’s see what today is made of.',
    'Early looks catch early trends.',
  ],
  noon: [
    'How is today measuring up?',
    'Halfway there. Which way is the line going?',
    'Lunch first. The charts will wait.',
    'Numbers go well with a sandwich.',
    'Midday is made for second looks.',
    'Take a breather, then take a look.',
    'A good moment to check your heading.',
  ],
  afternoon: [
    'One good chart can save a long meeting.',
    'There’s still time for one more question.',
    'Got a hunch? Let’s check it.',
    'No afternoon slump survives a good chart.',
    'Somewhere in there is the answer.',
    'What does today look like so far?',
    'Turn that question into a chart.',
    'Small changes are easier to spot from up here.',
  ],
  evening: [
    'Let’s see how the day added up.',
    'A calm look back at a busy day.',
    'Wrap up with the big picture.',
    'The dust has settled. What do the numbers say?',
    'One last look, then off you go.',
    'Tomorrow starts with what you learn tonight.',
    'The day’s numbers make good evening reading.',
  ],
  night: [
    'Good ideas don’t keep office hours.',
    'Quiet out there. Good time to think.',
    'The charts are awake if you are.',
    'Night owls spot what others miss.',
    'Just one more query. We’ve all said it.',
    'The stars are out, and so are the outliers.',
    'It may all look simpler in the morning.',
  ],
};
