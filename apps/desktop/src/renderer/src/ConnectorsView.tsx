import { useEffect, useState } from 'react';
import type { ConnectorView } from '../../shared/ipc';
import { api } from './api';
import { readable } from './errors';
import { FolderPicker, FolderShape } from './FolderPicker';
import { Group } from './Group';
import { McpCard } from './McpCard';

/** Connectors: folders of this PC the agent may use, and other apps that may use AutoBrowse. */
export function ConnectorsView({ onUse }: { onUse: (goal: string) => void }) {
  const [connectors, setConnectors] = useState<ConnectorView[]>([]);
  const [error, setError] = useState('');
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    void api.connectors().then(setConnectors);
    return api.onConnectorsChanged(setConnectors);
  }, []);

  if (picking) return <FolderPicker onDone={() => setPicking(false)} />;

  return (
    <div className="page wide">
      <header className="section-header">
        <h2>Connectors</h2>
      </header>
      <p className="hint lead">
        Give the agent something to work with besides web pages. Add a folder, then name it in a
        goal: “Upload the images of the folder Holidays to my album”.
      </p>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}

      {connectors.length > 0 && (
        <Group title="Connected">
          <div className="card-grid">
            {connectors.map((c) => (
              <FolderCard key={c.id} connector={c} onUse={onUse} onError={setError} />
            ))}
          </div>
        </Group>
      )}

      <Group title="Add a connector">
        <div className="service-grid">
          <button
            type="button"
            className="service"
            onClick={() => {
              setError('');
              setPicking(true);
            }}
          >
            <FolderIcon />
            Folder on this PC
          </button>
        </div>
      </Group>

      <ul className="facts">
        <li>The agent sees only the folders you add here, and only when a goal needs files.</li>
        <li>Before files leave this PC, it shows you which ones and to which site, and waits.</li>
        <li>
          The model sees file names, and the text of a text file it reads. It never sees what is in
          your pictures or other files. With a cloud model, names are sent to its provider, and
          reading a text file asks you first.
        </li>
        <li>It cannot change, move or delete your files.</li>
      </ul>

      <Group title="Use AutoBrowse from another app">
        <div className="card-grid">
          <McpCard />
        </div>
      </Group>
      <ul className="facts">
        <li>Only apps of this PC that have your access key can connect.</li>
        <li>
          They start runs and automations, answer the agent’s questions, and save automations. Every
          risky action still waits for your OK here: another app cannot give it.
        </li>
        <li>
          They see your automations with their results, and the runs they start. Claude Code sends
          what it sees to Anthropic, even when your model runs on this PC.
        </li>
        <li>They never see your passwords, your secrets, or the goals you ran yourself.</li>
      </ul>
    </div>
  );
}

function FolderCard({
  connector: c,
  onUse,
  onError,
}: {
  connector: ConnectorView;
  onUse: (goal: string) => void;
  onError: (message: string) => void;
}) {
  const [name, setName] = useState(c.name);
  useEffect(() => setName(c.name), [c.name]);
  const update = (patch: { name?: string; enabled?: boolean }) => {
    onError('');
    void api.updateConnector(c.id, patch).catch((e: unknown) => onError(readable(e)));
  };
  return (
    <article className={`tile ${c.enabled ? '' : 'off'}`} aria-label={c.name}>
      <div className="tile-head">
        <FolderIcon />
        <div className="tile-title grow">
          <input
            className="connector-name"
            value={name}
            maxLength={40}
            aria-label={`Name of ${c.name}`}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => (name.trim() ? name !== c.name && update({ name }) : setName(c.name))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          <span className={`fit-text ${c.available ? '' : 'too-large'}`}>
            {c.available
              ? `${c.files} file${c.files === 1 ? '' : 's'}${c.images > 0 ? `, ${c.images} image${c.images === 1 ? '' : 's'}` : ''}`
              : 'Not found: it was moved or deleted'}
          </span>
        </div>
        <label className="switch" title={c.enabled ? 'The agent can use it' : 'Off'}>
          <input
            type="checkbox"
            checked={c.enabled}
            aria-label={`Let the agent use ${c.name}`}
            onChange={(e) => update({ enabled: e.target.checked })}
          />
          <span />
        </label>
      </div>
      <code className="address" title={c.path}>
        {c.path}
      </code>
      <div className="tile-actions">
        <button
          type="button"
          disabled={!c.enabled || !c.available}
          onClick={() => onUse(`Upload the images of the folder "${c.name}" to `)}
        >
          Use in a goal
        </button>
        <button
          type="button"
          className="secondary danger"
          title="Your files are not touched"
          onClick={() => void api.deleteConnector(c.id)}
        >
          Remove
        </button>
      </div>
    </article>
  );
}

function FolderIcon() {
  return (
    <span className="avatar folder" aria-hidden>
      <FolderShape />
    </span>
  );
}
