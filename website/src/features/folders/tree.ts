import { atLeast, type Folder } from './foldersSlice';

const byName = (a: Folder, b: Folder) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

const rank = (folder: Folder) => (folder.myFolder ? 0 : folder.sharedMyFolder ? 1 : 2);

/**
 * The folders directly inside a folder, or at the top for null, in alphabetical
 * order. My Folder comes first, then other people's shared with the user.
 */
export function childrenOf(folders: Folder[], parentId: string | null): Folder[] {
  return folders.filter((folder) => folder.parentId === parentId).sort((a, b) => rank(a) - rank(b) || byName(a, b));
}

/** Whether a folder is a My Folder, the user's own or someone else's, rather than the organization's. */
export const isPersonal = (folder: Folder) => folder.myFolder || folder.sharedMyFolder;

/** Folders the user can't put things in, because they can only view them, if that. */
export function readOnly(folders: Folder[]): Set<string> {
  return new Set(folders.filter((folder) => !atLeast(folder.access, 'editor')).map((folder) => folder.id));
}

/** The folders from the top down to this one, inclusive. Empty if it isn't there. */
export function pathTo(folders: Folder[], id: string | null): Folder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const path: Folder[] = [];
  for (
    let folder = id ? byId.get(id) : undefined;
    folder;
    folder = folder.parentId ? byId.get(folder.parentId) : undefined
  ) {
    // A loop can't happen, but would hang the page.
    if (path.includes(folder)) {
      break;
    }
    path.unshift(folder);
  }
  return path;
}

/** The folder and everything inside it. */
export function withDescendants(folders: Folder[], id: string): Set<string> {
  const found = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      if (folder.parentId && found.has(folder.parentId) && !found.has(folder.id)) {
        found.add(folder.id);
        grew = true;
      }
    }
  }
  return found;
}

export const myFolderOf = (folders: Folder[]) => folders.find((folder) => folder.myFolder);
