import { Anchor, Text, Tooltip } from '@mantine/core';
import { Fragment } from 'react';
import { Link } from 'react-router';

import { useAppSelector } from '../../store';
import { useLanguage } from './languages';
import type { TableContext } from './querySlice';

/** How many are named before saying how many more there are. */
const most = 5;

/**
 * One quiet line that says what's defined about the tables the SQL read, so that
 * whoever wrote it counts as everyone else does. AI apps get the same.
 */
export function ContextHint() {
  const outcome = useAppSelector((state) => state.query.outcome);
  const { word } = useLanguage();
  if (outcome?.kind !== 'result' || outcome.context.length === 0) {
    return null;
  }
  const missing = outcome.context.filter((entry) => entry.notFound);
  const others = outcome.context.filter((entry) => !entry.notFound);
  return (
    <Text size="sm" c="dimmed" role="note" aria-label="Context for these tables">
      {missing.length > 0 && (
        <>
          Glint didn’t find the {missing.length === 1 ? 'condition' : 'conditions'} for <Names entries={missing} /> in this {word}.{' '}
        </>
      )}
      {others.length > 0 && (
        <>
          {missing.length > 0 ? 'Also defined' : 'Defined'} for these tables: <Names entries={others} />.
        </>
      )}
    </Text>
  );
}

/** Each opens in a new tab, so that the query stays. */
function Names({ entries }: { entries: TableContext[] }) {
  const more = entries.length - most;
  return (
    <>
      {entries.slice(0, most).map(({ id, name, meaning }, i) => (
        <Fragment key={id}>
          {i > 0 && ', '}
          <Tooltip label={meaning} multiline maw={320} events={{ hover: true, focus: true, touch: false }}>
            <Anchor component={Link} to={`/context/${id}`} target="_blank" inherit>
              {name}
            </Anchor>
          </Tooltip>
        </Fragment>
      ))}
      {more > 0 && `, and ${more} more`}
    </>
  );
}
