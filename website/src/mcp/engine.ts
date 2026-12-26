import type { Analysis, Choices } from '../charts/analyze/analysis';
import type { Analyze } from '../charts/analyze/engine';

/*
 * Stands in for charts/analyze/engine.ts on this page, as vite.mcp.config.ts
 * arranges. AI apps don't let a page run WebAssembly, so the server works out
 * the answers with the same analysis, and they come with the chart.
 */

let answers = new Map<string, Analysis>();

/** What tells the answers for one chart apart. */
export const answerKey = ({ series = 0, group }: Pick<Choices, 'series' | 'group'>) => JSON.stringify([series, group ?? null]);

/** Sets the answers for the one chart on the page, by the series each is about, before it's drawn. */
export function setAnswers(next: Map<string, Analysis>) {
  answers = next;
}

/** Without an answer, the chart is drawn without those lines. */
export const loadEngine = (): Promise<Analyze> =>
  Promise.resolve(({ choices = {} }) => {
    const answer = answers.get(answerKey(choices));
    if (!answer) {
      throw new Error('The chart came without its analysis.');
    }
    return answer;
  });
