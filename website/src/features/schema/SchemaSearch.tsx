import { Combobox, Group, Highlight, Text, TextInput, useCombobox } from '@mantine/core';
import { useHotkeys } from '@mantine/hooks';
import { useRef } from 'react';

import { ColumnIcon, SearchIcon, TableIcon, ViewIcon } from '../../components/icons';
import { useLanguage } from '../query/languages';
import type { TableName } from '../query/schemaSlice';
import { fullName, shortName, type Results } from './schema';

interface Props {
  text: string;
  onChange: (text: string) => void;
  /** What's searched for, marked where it's found in the results. */
  wanted: string;
  /** What to list under the box, or null where the page itself shows what was found. */
  results: Results | null;
  onPick: (table: TableName) => void;
}

/** Where a / is typed, rather than a shortcut. */
const takesText = 'input:not([type="radio"], [readonly]), textarea, [contenteditable="true"]';

/** Finds a table or column. On the diagram, it lists what it finds, to go to one. */
export function SchemaSearch({ text, onChange, wanted, results, onPick }: Props) {
  const language = useLanguage();
  const box = useRef<HTMLInputElement>(null);
  const toBox = (event: KeyboardEvent) => {
    if (!document.activeElement?.matches(takesText)) {
      event.preventDefault();
      box.current?.focus();
    }
  };
  // Mantine would ignore it in any input, such as the switch between the views, once that's clicked.
  useHotkeys([['/', toBox, { preventDefault: false }]], []);
  const list = useCombobox({ onDropdownClose: () => list.resetSelectedOption() });
  const listed = results !== null && wanted !== '';

  return (
    <Combobox
      store={list}
      onOptionSubmit={(at) => {
        onPick(results!.items[Number(at)]!.table);
        list.closeDropdown();
      }}
    >
      <Combobox.Target withKeyboardNavigation={listed}>
        <TextInput
          ref={box}
          w={{ base: '100%', xs: 300 }}
          aria-label="Find a table or column"
          aria-keyshortcuts="/"
          placeholder="Find a table or column"
          leftSection={<SearchIcon size={16} />}
          value={text}
          onChange={(event) => {
            onChange(event.currentTarget.value);
            list.openDropdown();
            // Enter goes to the first, unless another is chosen.
            list.selectFirstOption();
          }}
          onFocus={() => list.openDropdown()}
          onClick={() => list.openDropdown()}
          onBlur={() => list.closeDropdown()}
        />
      </Combobox.Target>
      <Combobox.Dropdown hidden={!listed}>
        <Combobox.Options mah="min(420px, 60dvh)" style={{ overflowY: 'auto' }} aria-label="Found">
          {results?.items.map(({ table, column }, at) => {
            const Icon = column ? ColumnIcon : table.kind === 'view' ? ViewIcon : TableIcon;
            return (
              <Combobox.Option key={`${fullName(table)}\u0000${column ?? ''}`} value={String(at)}>
                <Group gap="xs" wrap="nowrap">
                  <Text component="span" c="dimmed" display="flex">
                    <Icon size={14} />
                  </Text>
                  <Highlight component="span" highlight={wanted} size="sm" truncate>
                    {column ? `${shortName(table, language)}.${column}` : shortName(table, language)}
                  </Highlight>
                </Group>
              </Combobox.Option>
            );
          })}
          {results?.items.length === 0 && <Combobox.Empty>Nothing matches.</Combobox.Empty>}
        </Combobox.Options>
        {results !== null && results.more > 0 && (
          <Combobox.Footer>
            <Text size="xs" c="dimmed">
              And {results.more.toLocaleString()} more. Keep typing to narrow them down.
            </Text>
          </Combobox.Footer>
        )}
      </Combobox.Dropdown>
    </Combobox>
  );
}
