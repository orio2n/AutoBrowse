import { useEffect, useState, type FormEvent } from 'react';
import type { AccountView } from '../../shared/ipc';
import { api } from './api';
import { Avatar } from './Avatar';
import { readable } from './errors';
import { timeAgo } from './format';
import { logo } from './logos';
import { SERVICES, siteLogo, type Service } from './services';

type Editing = { account?: AccountView; service?: Service } | null;

const LAST_SIGN_IN = {
  'signed-in': { text: 'Signed in', tone: 'ok' },
  'needs-user': { text: 'Asked for a code', tone: '' },
  rejected: { text: 'Login or password refused', tone: 'error' },
  incomplete: { text: 'Sign-in not completed', tone: 'error' },
} as const;

/** Accounts: a login and password per site, so the browser signs in by itself. */
export function AccountsView({ onSignIn }: { onSignIn: (account: AccountView) => void }) {
  const [available, setAvailable] = useState(true);
  const [accounts, setAccounts] = useState<AccountView[]>([]);
  const [editing, setEditing] = useState<Editing>(null);

  useEffect(() => {
    void api.accounts().then((r) => {
      setAvailable(r.available);
      setAccounts(r.accounts);
    });
    return api.onAccountsChanged(setAccounts);
  }, []);

  return (
    <div className="page wide">
      <header className="section-header">
        <h2>Accounts</h2>
      </header>
      <p className="hint lead">
        Add the sites you use. When the agent opens one and it asks to sign in, the browser fills in
        your login and password by itself.
      </p>
      {!available && (
        <p className="error-text">
          This system offers no encrypted storage, so passwords cannot be kept.
        </p>
      )}

      {editing ? (
        <AccountForm
          key={editing.account?.id ?? editing.service?.site ?? 'other'}
          {...editing}
          onSaved={(list) => {
            setAccounts(list);
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        accounts.length > 0 && (
          <div className="card-grid">
            {accounts.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                onSignIn={() => onSignIn(account)}
                onEdit={() => setEditing({ account })}
              />
            ))}
          </div>
        )
      )}

      {!editing && available && (
        <>
          <h3 className="group-title">Add an account</h3>
          <div className="service-grid">
            {SERVICES.map((service) => (
              <button
                key={service.site}
                type="button"
                className="service"
                onClick={() => setEditing({ service })}
              >
                <Avatar name={service.name} logo={logo(service.logo)} />
                {service.name}
              </button>
            ))}
            <button type="button" className="service" onClick={() => setEditing({})}>
              <span className="avatar plus" aria-hidden>
                +
              </span>
              Other site
            </button>
          </div>
        </>
      )}

      <ul className="facts">
        <li>Passwords are encrypted on this PC by your system and never shown again.</li>
        <li>The AI model never sees your password. The browser types it, only on that site.</li>
        <li>
          If a site asks for a code or a CAPTCHA, the agent stops and asks you to complete it in the
          browser. After a refused password it does not try again.
        </li>
      </ul>
    </div>
  );
}

function AccountCard({
  account,
  onSignIn,
  onEdit,
}: {
  account: AccountView;
  onSignIn: () => void;
  onEdit: () => void;
}) {
  const last = account.lastSignIn;
  const outcome = last && last.status !== 'refused' ? LAST_SIGN_IN[last.status] : undefined;
  return (
    <article className="tile account" aria-label={account.label}>
      <div className="tile-head">
        <Avatar name={account.label} logo={siteLogo(account.site)} />
        <div className="tile-title">
          <strong>{account.label}</strong>
          <span className="hint">{account.username}</span>
        </div>
      </div>
      <div className="chips">
        <span className="pill">{account.site}</span>
        <span className="pill">{account.askFirst ? 'Asks you first' : 'Automatic'}</span>
        {last && outcome && (
          <span className={`pill ${outcome.tone}`}>
            {outcome.text} · {timeAgo(last.at)}
          </span>
        )}
      </div>
      <div className="tile-actions">
        <button type="button" onClick={onSignIn}>
          Sign in now
        </button>
        <button type="button" className="secondary" onClick={onEdit}>
          Edit
        </button>
        <button
          type="button"
          className="secondary danger"
          onClick={() => {
            if (confirm(`Delete the account "${account.label}" and its stored password?`)) {
              void api.deleteAccount(account.id);
            }
          }}
        >
          Delete
        </button>
      </div>
    </article>
  );
}

function AccountForm({
  account,
  service,
  onSaved,
  onCancel,
}: {
  account?: AccountView;
  service?: Service;
  onSaved: (accounts: AccountView[]) => void;
  onCancel: () => void;
}) {
  const name = account?.label ?? service?.name;
  const [label, setLabel] = useState(name ?? '');
  const [site, setSite] = useState(account?.site ?? service?.site ?? '');
  const [loginUrl, setLoginUrl] = useState(account?.loginUrl ?? service?.loginUrl ?? '');
  const [username, setUsername] = useState(account?.username ?? '');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [automatic, setAutomatic] = useState(!account?.askFirst);
  const [error, setError] = useState('');
  const other = !account && !service;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    try {
      onSaved(
        await api.saveAccount({
          ...(account ? { id: account.id } : {}),
          label,
          site,
          loginUrl,
          username,
          askFirst: !automatic,
          ...(password ? { password } : {}),
        }),
      );
    } catch (e) {
      setError(readable(e));
    }
  };

  const siteFields = (
    <>
      <label>
        Site
        <input
          value={site}
          onChange={(e) => setSite(e.target.value)}
          placeholder="example.com"
          required
          spellCheck={false}
          autoFocus={other}
        />
      </label>
      <label>
        Name
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder={site || 'My account'}
          maxLength={60}
        />
      </label>
      <label>
        Sign-in page (optional)
        <input
          value={loginUrl}
          onChange={(e) => setLoginUrl(e.target.value)}
          placeholder="https://example.com/login"
          spellCheck={false}
        />
      </label>
    </>
  );

  return (
    <form className="card provider-form account-form" onSubmit={save}>
      <div className="tile-head">
        {name ? (
          <Avatar name={name} logo={siteLogo(site)} />
        ) : (
          <span className="avatar plus" aria-hidden>
            +
          </span>
        )}
        <strong>{account ? `Edit ${account.label}` : name ? `Add ${name}` : 'Add a site'}</strong>
      </div>
      {other && siteFields}
      <label>
        Login
        <input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="User name, email or phone number"
          required
          spellCheck={false}
          autoComplete="off"
          autoFocus={!other}
        />
      </label>
      <div className="field-block">
        <label htmlFor="account-password">Password</label>
        <div className="row">
          <input
            id="account-password"
            type={visible ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={account ? 'Stored. Type a new one to replace it.' : ''}
            required={!account}
            spellCheck={false}
            autoComplete="new-password"
          />
          <button type="button" className="secondary" onClick={() => setVisible((v) => !v)}>
            {visible ? 'Hide' : 'Show'}
          </button>
        </div>
      </div>
      <div className="check">
        <label className="switch">
          <input
            type="checkbox"
            checked={automatic}
            onChange={(e) => setAutomatic(e.target.checked)}
            aria-label="Sign in automatically"
          />
          <span />
        </label>
        <span>
          Sign in automatically
          <span className="hint"> · {automatic ? 'without asking' : 'asks you each time'}</span>
        </span>
      </div>
      {!other && (
        <details>
          <summary className="hint">Site and sign-in page</summary>
          {siteFields}
        </details>
      )}
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit">Save</button>
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
