import { timestampDate } from '@bufbuild/protobuf/wkt';

import { SuggestionKind, SuggestionStatus, type Suggestion } from '../../gen/glint/v1/suggestion_pb';

export const suggestionPath = (id: string) => `/context/suggestions/${id}`;

/** What a suggestion would do, such as "Change Customer". */
export const whatItDoes = ({ kind, name }: Pick<Suggestion, 'kind' | 'name'>) =>
  `${kind === SuggestionKind.ADD ? 'Add' : kind === SuggestionKind.REMOVE ? 'Archive' : 'Change'} ${name}`;

/** Whose idea something was, such as "Ben, through Claude". */
export function whose({ suggestedBy, app, mine = false }: Pick<Suggestion, 'suggestedBy' | 'app'> & { mine?: boolean }) {
  const who = mine ? 'You' : suggestedBy || 'Someone who left';
  return app ? `${who}, through ${app}` : who;
}

export const statuses: Record<SuggestionStatus, string> = {
  [SuggestionStatus.UNSPECIFIED]: '',
  [SuggestionStatus.OPEN]: 'Waiting',
  [SuggestionStatus.APPROVED]: 'Approved',
  [SuggestionStatus.DECLINED]: 'Declined',
  [SuggestionStatus.WITHDRAWN]: 'Withdrawn',
};

/** The day something happened, for lists. */
export const dayOf = (at: Parameters<typeof timestampDate>[0] | undefined) =>
  at ? timestampDate(at).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '';
