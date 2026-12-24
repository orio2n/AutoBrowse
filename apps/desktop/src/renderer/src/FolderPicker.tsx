import { useCallback, useEffect, useRef, useState } from 'react';
import type { FolderListing } from '../../shared/ipc';
import { api } from './api';
import { readable } from './errors';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Choose a folder while seeing what is in it: subfolders, files and small pictures of them. */
export function FolderPicker({ onDone }: { onDone: () => void }) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);

  const open = useCallback(async (path?: string) => {
    const request = ++latest.current;
    setError('');
    try {
      const found = await api.browseFolder(path);
      // A slower folder clicked before must not replace this one.
      if (request === latest.current) setListing(found);
    } catch (e) {
      if (request === latest.current) setError(readable(e));
    }
  }, []);
  useEffect(() => void open(), [open]);

  const add = async (path?: string) => {
    setError('');
    try {
      if (await api.addFolder(path)) onDone();
    } catch (e) {
      setError(readable(e));
    }
  };

  const hidden = listing
    ? listing.folderCount + listing.fileCount - listing.folders.length - listing.files.length
    : 0;
  return (
    <div className="page wide folder-picker">
      <header className="section-header">
        <h2>Choose a folder</h2>
      </header>
      <div className="picker-body">
        <nav className="picker-places" aria-label="Places">
          {listing?.places.map((place) => (
            <button
              key={place.path}
              type="button"
              className={place.path === listing.path ? 'selected' : ''}
              onClick={() => void open(place.path)}
            >
              {place.name}
            </button>
          ))}
        </nav>
        <div className="picker-main">
          <nav className="picker-crumbs" aria-label="Current folder">
            {listing?.crumbs.map((crumb, i) => (
              <span key={crumb.path}>
                {i > 0 && <span aria-hidden> › </span>}
                <button
                  type="button"
                  className="link"
                  disabled={i === listing.crumbs.length - 1}
                  onClick={() => void open(crumb.path)}
                >
                  {crumb.name}
                </button>
              </span>
            ))}
          </nav>
          {!listing && !error && <p className="hint">Opening…</p>}
          {listing && listing.folderCount + listing.fileCount === 0 && (
            <p className="hint">This folder is empty.</p>
          )}
          {listing && (
            <div className="picker-grid" key={listing.path}>
              {listing.folders.map((folder) => (
                <button
                  key={folder.path}
                  type="button"
                  className="picker-item folder"
                  title={folder.name}
                  onClick={() => void open(folder.path)}
                >
                  <span className="picker-image">
                    <FolderShape />
                  </span>
                  <span className="picker-name">{folder.name}</span>
                  <span className="hint">
                    {folder.items === undefined ? 'No access' : plural(folder.items, 'item')}
                  </span>
                </button>
              ))}
              {listing.files.map((file) => (
                <div key={file.path} className="picker-item" title={file.name}>
                  <Preview file={file} />
                  <span className="picker-name">{file.name}</span>
                </div>
              ))}
            </div>
          )}
          {hidden > 0 && <p className="hint">And {hidden} more, not shown here.</p>}
        </div>
      </div>
      <footer className="picker-foot">
        <div className="grow">
          {listing && (
            <>
              <strong>{listing.name}</strong>{' '}
              <span className="hint">
                {plural(listing.fileCount, 'file')}, {plural(listing.folderCount, 'folder')}
              </span>
            </>
          )}
          {(error || listing?.refused) && (
            <p className={error ? 'error-text' : 'hint'} role={error ? 'alert' : undefined}>
              {error || listing?.refused}
            </p>
          )}
        </div>
        <button
          type="button"
          className="secondary"
          title="Use the dialog of your system, for a network folder for example"
          onClick={() => void add()}
        >
          Other location…
        </button>
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
        <button
          type="button"
          disabled={!listing || Boolean(listing.refused)}
          onClick={() => listing && void add(listing.path)}
        >
          Use this folder
        </button>
      </footer>
    </div>
  );
}

/** A small picture of the file, asked for once it is on screen; its type until then. */
function Preview({ file }: { file: FolderListing['files'][number] }) {
  const box = useRef<HTMLSpanElement>(null);
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    if (!file.picture || !box.current) return;
    let gone = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void api
        .fileThumbnail(file.path)
        .then((found) => !gone && setImage(found))
        .catch(() => undefined);
    });
    observer.observe(box.current);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [file]);
  const type = /\.([^.]{1,5})$/.exec(file.name)?.[1] ?? 'file';
  return (
    <span className="picker-image" ref={box}>
      {image ? <img src={image} alt="" draggable={false} /> : <span>{type.toUpperCase()}</span>}
    </span>
  );
}

export function FolderShape() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}
