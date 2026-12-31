/**
 * How many times longer things may take. GitHub's computers have fewer and
 * slower processors than those that people develop on.
 */
const allowance = process.env.GITHUB_ACTIONS === 'true' ? 3 : 1;

/**
 * The longest the screen may take to catch up with the mouse, in milliseconds:
 * for half of the movements, for 95 in 100, and for all. Up to 100 feels
 * instant. When these were set, in December 2026, moving a chart took about 25,
 * resizing one up to 40, and picking one up 150.
 */
export const limits = { typical: 50 * allowance, slow: 100 * allowance, slowest: 300 * allowance };
