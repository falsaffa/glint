import file from './analysis.wasm?url&inline';
import { engine } from './engine';

/** The real analysis, for tests, which can't download it. */
export const testEngine = engine(
  new WebAssembly.Module(Uint8Array.from(atob(file.slice(file.indexOf(',') + 1)), (character) => character.charCodeAt(0))),
);
