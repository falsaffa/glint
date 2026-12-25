import { Button } from '@mantine/core';
import { useState } from 'react';

import { ItemShareDialog, type SharedItem } from './ItemShareDialog';

/** Opens Share… for a chart, dashboard, or document, which anyone who can open it can share. */
export function ShareButton({ item }: { item: SharedItem }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="default" onClick={() => setOpen(true)}>
        Share…
      </Button>
      {open && <ItemShareDialog item={item} onClose={() => setOpen(false)} />}
    </>
  );
}
