import { Button } from '@mantine/core';
import { useState } from 'react';

import { HeaderIconButton } from '../../components/HeaderIconButton';
import { ShareIcon } from '../../components/icons';
import { ItemShareDialog, type SharedItem } from './ItemShareDialog';

interface Props {
  item: SharedItem;
  /** Shows an icon instead of the word, for beside other icon buttons. */
  icon?: boolean;
}

/** Opens Share… for a chart, dashboard, or document, which anyone who can open it can share. */
export function ShareButton({ item, icon = false }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {icon ? (
        <HeaderIconButton label="Share…" icon={ShareIcon} onClick={() => setOpen(true)} />
      ) : (
        <Button variant="default" onClick={() => setOpen(true)}>
          Share…
        </Button>
      )}
      {open && <ItemShareDialog item={item} onClose={() => setOpen(false)} />}
    </>
  );
}
