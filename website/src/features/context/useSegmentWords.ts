import { useAppSelector } from '../../store';
import { languageOf, type Language } from '../query/languages';

/**
 * How a segment on a connection is put: in rows and SQL, or for MongoDB in documents and $match. The app loads the
 * connections the user can query, which are the only ones whose segments they see. Until then, it's SQL.
 */
export function useSegmentWords(connectionId: string): Language['segment'] {
  const connection = useAppSelector((state) => state.connections.items?.find((c) => c.id === connectionId));
  return languageOf(connection).segment;
}

/** "Rows", from "rows". */
export const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
