/**
 * Connectors (ADR-018): what the user lets the agent use besides web pages. The agent only knows
 * this interface; the app implements it and decides what is behind it. A folder is the first kind.
 */

export interface FileEntry {
  /** Path inside the folder, with "/" between its parts: "trip/beach.jpg". */
  name: string;
  bytes: number;
}

export interface FolderConnector {
  kind: 'folder';
  /** The name the user gave it: the model and the goal call it by this name. */
  name: string;
  list(): Promise<FileEntry[]>;
  /** Text of a small text file. Throws a message the model can read for anything else. */
  read(file: string): Promise<string>;
  /** Full path of a file of the folder. Never shown to the model. */
  path(file: string): Promise<string>;
}

export type Connector = FolderConnector;

const FILE_WORDS =
  /\b(folder|director(y|ies)|files?|upload\w*|attach\w*|images?|photos?|pictures?|documents?|pdfs?|dossiers?|fichiers?|téléverse\w*|envoie\w*|joi(n|ns|ndre|gnez)|importe\w*|ordner|datei(en)?|bilder|carpetas?|archivos?|imágenes)\b/iu;

/**
 * The connectors a goal needs: those it names, or all of them when it speaks of files. For any
 * other goal the model is not told about them, which keeps its choice of actions short.
 */
export function connectorsFor(goal: string, all: readonly Connector[]): Connector[] {
  const text = goal.toLowerCase();
  const named = all.filter((c) => text.includes(c.name.toLowerCase()));
  if (named.length > 0) return named;
  return FILE_WORDS.test(goal) ? [...all] : [];
}

export function findFolder(
  name: string,
  connectors: readonly Connector[],
): FolderConnector | undefined {
  const plain = (s: string) => s.toLowerCase().replace(/^@/, '').trim();
  const folders = connectors.filter((c) => c.kind === 'folder');
  return (
    folders.find((c) => plain(c.name) === plain(name)) ??
    // With a single folder, a model that misspells its name can only mean that one.
    (folders.length === 1 ? folders[0] : undefined)
  );
}

const IMAGE = /\.(jpe?g|png|gif|webp|avif|heic|bmp|svg|tiff?)$/i;
const VIDEO = /\.(mp4|mov|webm|mkv|avi)$/i;
const ALL_IMAGES = /^(all )?(the )?(images?|photos?|pictures?)$/i;
const ALL_VIDEOS = /^(all )?(the )?videos?$/i;

/**
 * Files a request stands for: names, patterns ("*.jpg"), "images", "videos" or "*". Requests that
 * match nothing are returned, so that the model can be told.
 */
export function chooseFiles(
  requests: readonly string[],
  files: readonly FileEntry[],
): { chosen: FileEntry[]; missing: string[] } {
  const chosen = new Map<string, FileEntry>();
  const missing: string[] = [];
  for (const raw of requests) {
    const request = raw
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\.?\//, '');
    const base = (name: string) => name.slice(name.lastIndexOf('/') + 1);
    let found: FileEntry[];
    if (request === '*' || /^all( files)?$/i.test(request)) found = [...files];
    else if (ALL_IMAGES.test(request)) found = files.filter((f) => IMAGE.test(f.name));
    else if (ALL_VIDEOS.test(request)) found = files.filter((f) => VIDEO.test(f.name));
    else if (request.includes('*')) {
      const pattern = new RegExp(
        `^${request.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*')}$`,
        'i',
      );
      found = files.filter((f) => pattern.test(f.name) || pattern.test(base(f.name)));
    } else {
      const wanted = request.toLowerCase();
      found = files.filter((f) => f.name.toLowerCase() === wanted);
      if (found.length === 0) found = files.filter((f) => base(f.name).toLowerCase() === wanted);
      // The same name in two subfolders: which one is meant is not clear.
      if (found.length > 1) found = [];
    }
    if (found.length === 0) missing.push(raw);
    for (const file of found) chosen.set(file.name, file);
  }
  return { chosen: [...chosen.values()], missing };
}

const MAX_LISTED = 40;

/** The files of a folder, for the model: names only, cut short when there are many. */
export function describeFiles(files: readonly FileEntry[], contains?: string): string {
  const wanted = contains?.trim().toLowerCase();
  const matching = wanted
    ? chooseFiles([wanted], files).chosen.concat(
        files.filter((f) => f.name.toLowerCase().includes(wanted)),
      )
    : files;
  const names = [...new Set(matching.map((f) => f.name))];
  if (names.length === 0) return wanted ? `No file matches "${contains}"` : 'This folder is empty';
  const rest = names.length - MAX_LISTED;
  return `${names.length} file${names.length === 1 ? '' : 's'}: ${names.slice(0, MAX_LISTED).join(', ')}${
    rest > 0 ? ` and ${rest} more (use contains to narrow the list)` : ''
  }`;
}
