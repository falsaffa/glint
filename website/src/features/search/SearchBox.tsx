import { Kbd, Modal, UnstyledButton } from '@mantine/core';
import { useDisclosure, useHotkeys, useOs } from '@mantine/hooks';

import { SearchIcon } from '../../components/icons';
import { SearchPanel } from './SearchPanel';

/**
 * The header's search box, and the dialog it opens. It looks like a text box,
 * but it's a button: typing happens in the dialog, which has room for filters
 * and results. ⌘K, or Ctrl+K away from a Mac, opens it from anywhere.
 */
export function SearchBox() {
  const os = useOs({ getValueInEffect: false });
  const mac = os === 'macos' || os === 'ios';
  const [opened, { open, close }] = useDisclosure(false);
  // Not Mantine's "mod", which takes Ctrl+K on a Mac too. There it deletes to
  // the end of the line in the SQL editor. It works while typing, in a field or
  // an editor, so no tags are ignored.
  useHotkeys([[mac ? 'meta+K' : 'ctrl+K', open]], [], true);
  return (
    <>
      <UnstyledButton
        className="glint-nav-item glint-nav-search"
        aria-label="Search"
        aria-haspopup="dialog"
        aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
        onClick={open}
      >
        <SearchIcon size={15} />
        <span className="glint-nav-search-label">Search</span>
        <Kbd size="xs" className="glint-nav-search-label">
          {mac ? '⌘K' : 'Ctrl K'}
        </Kbd>
      </UnstyledButton>
      {/* In parts, since only the content is the dialog, and has no title to name it by. */}
      <Modal.Root opened={opened} onClose={close} size={640} yOffset={80}>
        <Modal.Overlay />
        <Modal.Content aria-label="Search" radius="lg">
          <Modal.Body p={0}>
            <SearchPanel onClose={close} />
          </Modal.Body>
        </Modal.Content>
      </Modal.Root>
    </>
  );
}
