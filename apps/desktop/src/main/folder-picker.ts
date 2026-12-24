import { app, nativeImage } from 'electron';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { FolderListing, FolderPlace } from '../shared/ipc';
import { LEFT_OUT } from './connectors';

/**
 * What the folder picker shows. The system's own folder dialog hides files on Windows, which
 * makes it hard to tell folders apart: this one shows what is in them.
 */

const MAX_SHOWN = 500;
const THUMBNAIL = /\.(jpe?g|png|gif|webp|avif|heic|bmp|mp4|mov|mkv|webm|pdf)$/i;
const THUMBNAIL_SIZE = { width: 160, height: 120 };
/** Folders of the system that nobody means to choose. */
const SYSTEM = /^(\$|system volume information$|recovery$|programdata$|appdata$)/i;

/** A folder of this PC. Asking a network address for files would sign in to it: not from here. */
function localPath(path: string): string {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path)) throw new Error('Choose a folder of this PC');
  return resolve(path);
}

const isFolder = (path: string) =>
  stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );

let known: Promise<FolderPlace[]> | undefined;

/** Pictures, Documents… and the drives. */
async function findPlaces(): Promise<FolderPlace[]> {
  const usual = (
    [
      ['Pictures', 'pictures'],
      ['Documents', 'documents'],
      ['Downloads', 'downloads'],
      ['Desktop', 'desktop'],
      ['Videos', 'videos'],
      ['Music', 'music'],
    ] as const
  ).flatMap(([name, id]) => {
    try {
      return [{ name, path: app.getPath(id) }];
    } catch {
      return [];
    }
  });
  const roots =
    process.platform === 'win32'
      ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => ({
          name: `Drive ${letter}:`,
          path: `${letter}:\\`,
        }))
      : [{ name: 'Computer', path: '/' }];
  const all = [...usual, ...roots];
  const there = await Promise.all(
    // A network drive that is away can take long to say so.
    all.map(({ path }) =>
      Promise.race([
        isFolder(path),
        new Promise<boolean>((done) => setTimeout(() => done(false), 1500)),
      ]),
    ),
  );
  return all.filter((_, i) => there[i]);
}

/** What a folder holds, subfolders first. Without a path: Pictures, or the first place there is. */
export async function browseFolder(
  asked: string | undefined,
  refusal: (path: string) => string | null,
): Promise<FolderListing> {
  // Looked up again each time the picker opens: a drive may have been plugged in.
  if (asked === undefined || !known) known = findPlaces();
  const places = await known;
  const path = asked === undefined ? (places[0]?.path ?? app.getPath('home')) : localPath(asked);
  const entries = await readdir(path, { withFileTypes: true }).catch(() => {
    throw new Error(`"${basename(path) || path}" cannot be opened`);
  });
  const seen = entries
    .filter((e) => !LEFT_OUT.test(e.name) && !SYSTEM.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const folders = seen.filter((e) => e.isDirectory());
  const files = seen.filter((e) => e.isFile());

  const crumbs: FolderPlace[] = [];
  for (let at = path; ; at = dirname(at)) {
    crumbs.unshift({ name: basename(at) || at, path: at });
    if (dirname(at) === at) break;
  }
  const refused = refusal(path);
  return {
    path,
    name: basename(path) || path,
    crumbs,
    places,
    folders: await Promise.all(
      folders.slice(0, MAX_SHOWN).map(async ({ name }) => {
        const inside = await readdir(join(path, name)).catch(() => null);
        const items = inside?.filter((n) => !LEFT_OUT.test(n)).length;
        return { name, path: join(path, name), ...(items === undefined ? {} : { items }) };
      }),
    ),
    files: files.slice(0, MAX_SHOWN).map(({ name }) => ({
      name,
      path: join(path, name),
      picture: THUMBNAIL.test(name),
    })),
    folderCount: folders.length,
    fileCount: files.length,
    ...(refused ? { refused } : {}),
  };
}

/** A small picture of a file, made by the system; null when it has none. */
export async function fileThumbnail(asked: string): Promise<string | null> {
  const path = localPath(asked);
  if (!THUMBNAIL.test(path) || process.platform === 'linux') return null;
  const image = await nativeImage.createThumbnailFromPath(path, THUMBNAIL_SIZE).catch(() => null);
  return image && !image.isEmpty() ? image.toDataURL() : null;
}
