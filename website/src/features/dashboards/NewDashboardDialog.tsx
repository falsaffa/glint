import { useNavigate } from 'react-router';

import { dashboardClient } from '../../api/clients';
import { CreateFolderDialog } from '../folders/FolderDialogs';
import { myFolderOf } from '../folders/tree';
import { useFolders } from '../folders/useFolders';

interface Props {
  /** The folder to suggest, if it's one the dashboard can go in. Otherwise, My Folder. */
  folderId?: string | null;
  onClose: () => void;
}

/** Names a new dashboard and picks its folder, then opens it, ready to edit. */
export function NewDashboardDialog({ folderId, onClose }: Props) {
  const { items } = useFolders();
  const navigate = useNavigate();
  if (!items) {
    return null;
  }
  const suggested = items.some((folder) => folder.id === folderId) ? folderId! : (myFolderOf(items)?.id ?? '');
  return (
    <CreateFolderDialog
      title="New dashboard"
      action="Create dashboard"
      allowTop={false}
      folders={items}
      initialLocation={suggested}
      onClose={onClose}
      onSubmit={async (folderId, name) => {
        const { dashboard } = await dashboardClient.createDashboard({
          folderId,
          input: { name, description: '', charts: [] },
        });
        if (dashboard) {
          void navigate(`/dashboards/${dashboard.id}`, { state: { edit: true } });
        }
      }}
    />
  );
}
