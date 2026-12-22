import { Button, Input, Popover, ScrollArea } from '@mantine/core';
import { useState } from 'react';

import type { Folder } from './foldersSlice';
import { FolderTree } from './FolderTree';
import { pathTo, readOnly } from './tree';

/** The top of the organization's folders, as a location. */
export const organizationTop = '';

/** How a location reads, such as "Organization › Finance › Revenue" or "My Folder › Drafts". */
export function locationLabel(folders: Folder[], location: string): string {
  const path = pathTo(folders, location || null);
  const names = path.map((folder) => folder.name);
  return (path[0]?.myFolder ? names : ['Organization', ...names]).join(' › ');
}

interface Props {
  label: string;
  folders: Folder[];
  /** A folder's id, or `organizationTop`. */
  value: string;
  onChange: (location: string) => void;
  /** Whether the top of the organization's folders can be chosen. Only folders can go there. */
  allowTop?: boolean;
}

/**
 * Shows where something goes, and opens the folders to choose another place,
 * among those the user can edit. Escape or a click outside closes them.
 */
export function FolderPicker({ label, folders, value, onChange, allowTop = false }: Props) {
  const [opened, setOpened] = useState(false);
  // It stays open after a choice, so a folder can be chosen and then opened to go deeper.
  const choose = onChange;
  return (
    <Input.Wrapper label={label}>
      <Popover opened={opened} onChange={setOpened} position="bottom-start" width="target" shadow="md" trapFocus>
        <Popover.Target>
          <Button
            variant="default"
            fullWidth
            justify="space-between"
            rightSection="▾"
            onClick={() => setOpened((open) => !open)}
            aria-label={`${label}: ${locationLabel(folders, value)}`}
            styles={{ label: { overflow: 'hidden', textOverflow: 'ellipsis' } }}
          >
            {locationLabel(folders, value)}
          </Button>
        </Popover.Target>
        <Popover.Dropdown p={4}>
          <ScrollArea.Autosize mah={320} type="auto">
            <FolderTree
              folders={folders}
              selected={value || null}
              onSelect={choose}
              disabled={readOnly(folders)}
              topLevel={
                allowTop ? { selected: value === organizationTop, onSelect: () => choose(organizationTop) } : undefined
              }
            />
          </ScrollArea.Autosize>
        </Popover.Dropdown>
      </Popover>
    </Input.Wrapper>
  );
}
