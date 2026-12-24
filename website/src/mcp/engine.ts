import type { Analysis } from '../charts/analyze/analysis';
import type { Analyze } from '../charts/analyze/engine';

/*
 * Stands in for charts/analyze/engine.ts on this page, as vite.mcp.config.ts
 * arranges. AI apps don't let a page run WebAssembly, so the server works out
 * the answer with the same analysis, and it comes with the chart.
 */

let answer: Analysis | null = null;

/** Sets the answer for the one chart on the page, before it's drawn. */
export function setAnswer(analysis: Analysis | null) {
  answer = analysis;
}

/** Without an answer, the chart says that its lines are missing. */
export const loadEngine = (): Promise<Analyze> =>
  Promise.resolve(() => {
    if (!answer) {
      throw new Error('The chart came without its analysis.');
    }
    return answer;
  });
