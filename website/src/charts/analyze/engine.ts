import type { Analysis, AnalysisRequest } from './analysis';
import file from './analysis.wasm?url';

interface Exports {
  memory: WebAssembly.Memory;
  reserve: (length: number) => number;
  analyze: (request: number, length: number) => number;
}

/** Works out what a chart's values say. The same request always gets the same answer. */
export type Analyze = (request: AnalysisRequest) => Analysis;

/** Makes the analysis from its compiled file, which the server runs too. */
export function engine(module: WebAssembly.Module): Analyze {
  return ({ config, data: { columns, rows, truncated }, now, choices }) => {
    const request = new TextEncoder().encode(JSON.stringify({ config, columns, rows, truncated, now, choices }));
    // Each run gets a fresh copy, and so clean memory.
    const { memory, reserve, analyze } = new WebAssembly.Instance(module).exports as unknown as Exports;
    const at = reserve(request.length);
    new Uint8Array(memory.buffer, at, request.length).set(request);
    const out = analyze(at, request.length);
    const length = new DataView(memory.buffer).getUint32(out, true);
    const answer = JSON.parse(new TextDecoder().decode(new Uint8Array(memory.buffer, out + 4, length))) as
      Analysis | { error: string };
    if ('error' in answer) {
      throw new Error(`The analysis didn't understand its request: ${answer.error}`);
    }
    return answer;
  };
}

let loading: Promise<Analyze> | null = null;

/** Downloads the analysis the first time it's needed. After a failure, asking again tries again. */
export function loadEngine(): Promise<Analyze> {
  loading ??= fetch(file)
    .then((response) => {
      if (!response.ok) {
        throw new Error(`The analysis didn't download: ${response.status}`);
      }
      return response.arrayBuffer();
    })
    .then((bytes) => WebAssembly.compile(bytes))
    .then(engine)
    .catch((error: unknown) => {
      loading = null;
      throw error;
    });
  return loading;
}
