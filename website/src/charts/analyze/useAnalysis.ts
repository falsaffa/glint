import { useCallback, useEffect, useMemo, useState } from 'react';

import type { ChartData } from '../resolve';
import type { Analysis, AnalysisRequest } from './analysis';
import { loadEngine, type Analyze } from './engine';

export type AnalysisState =
  | { status: 'loading' }
  /** It didn't download, or didn't work. */
  | { status: 'failed'; retry: () => void }
  | { status: 'done'; analysis: Analysis };

/** How many answers to keep for each result, so that going back to one is immediate. */
const kept = 12;
const answers = new WeakMap<ChartData, Map<string, Analysis>>();

/** What the analysis reads of a config. A change to anything else, such as a title, needs no new answer. */
function relevant({ config }: AnalysisRequest): object {
  if (config.type !== 'series') {
    return { type: config.type };
  }
  const { type, x, series, analysis } = config as typeof config & { analysis?: object };
  return {
    type,
    x: { column: x.column, type: x.type },
    series: series.map(({ column, splitBy }) => ({ column, splitBy: splitBy && { column: splitBy.column } })),
    analysis,
  };
}

/** The answer to a request, from memory if the panel or the chart has already asked. */
function answer(analyze: Analyze, request: AnalysisRequest): Analysis {
  const config = relevant(request);
  const key = JSON.stringify([config, request.now, request.choices]);
  const known = answers.get(request.data) ?? new Map<string, Analysis>();
  answers.set(request.data, known);
  let found = known.get(key);
  if (!found) {
    found = analyze({ ...request, config: config as AnalysisRequest['config'] });
    if (known.size === kept) {
      known.delete(known.keys().next().value!);
    }
    known.set(key, found);
  }
  return found;
}

/**
 * Analyzes a chart in the browser. Nothing is downloaded or worked out while the
 * request is null. Keep the request the same between renders, such as with useMemo.
 */
export function useAnalysis(request: AnalysisRequest | null): AnalysisState | null {
  const [analyze, setAnalyze] = useState<{ run: Analyze } | 'loading' | 'failed'>('loading');
  const needed = request !== null;
  useEffect(() => {
    if (!needed || analyze !== 'loading') {
      return;
    }
    let left = false;
    loadEngine().then(
      (run) => left || setAnalyze({ run }),
      () => left || setAnalyze('failed'),
    );
    return () => {
      left = true;
    };
  }, [needed, analyze]);
  const retry = useCallback(() => setAnalyze('loading'), []);

  return useMemo(() => {
    if (!request) {
      return null;
    }
    if (analyze === 'loading') {
      return { status: 'loading' };
    }
    if (analyze === 'failed') {
      return { status: 'failed', retry };
    }
    try {
      return { status: 'done', analysis: answer(analyze.run, request) };
    } catch {
      return { status: 'failed', retry };
    }
  }, [request, analyze, retry]);
}
