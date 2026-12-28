import { useNavigate } from 'react-router';

import { documentClient } from '../../api/clients';
import { CreateFolderDialog } from '../folders/FolderDialogs';
import { folderForNew } from '../folders/tree';
import { useFolders } from '../folders/useFolders';

interface Props {
  /** The folder to suggest, if it's one the document can go in. Otherwise, My Folder. */
  folderId?: string | null;
  onClose: () => void;
}

/** Names a new document and picks its folder, then opens it, ready to write. */
export function NewDocumentDialog({ folderId, onClose }: Props) {
  const { items } = useFolders();
  const navigate = useNavigate();
  if (!items) {
    return null;
  }
  return (
    <CreateFolderDialog
      title="New document"
      action="Create document"
      allowTop={false}
      folders={items}
      initialLocation={folderForNew(items, folderId)}
      onClose={onClose}
      onSubmit={async (folderId, name) => {
        const { document } = await documentClient.createDocument({ folderId, input: { name } });
        if (document) {
          void navigate(`/documents/${document.id}`, { state: { edit: true } });
        }
      }}
    />
  );
}
