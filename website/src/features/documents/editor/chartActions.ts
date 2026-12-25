import { createContext } from 'react';

import type { CopyFrom } from '../CopyChartDialog';

/** What a row's figures ask of the editor around them, which owns the dialogs and the way to the chart editor. */
export interface ChartActions {
  documentId: string;
  /** Starts a new chart in the chart editor, beside the one in a row, or where the cursor is. */
  newChart: (besideRow: string | null, slash?: number | null) => void;
  /** Opens the editor for one of the document's charts. */
  editChart: (chartId: string) => void;
  /* A slash typed to open the Insert menu goes when the chart is put in. */
  /** Asks which chart to copy in, beside the one in a row, or where the cursor is. */
  copyChart: (from: CopyFrom, besideRow: string | null, slash?: number | null) => void;
  /** Whether the document has room for another chart. */
  hasRoom: () => boolean;
}

export const ChartActionsContext = createContext<ChartActions>({
  documentId: '',
  newChart: () => {},
  editChart: () => {},
  copyChart: () => {},
  hasRoom: () => false,
});
