// vs-21: choose the app's icon, the maker or the furnace.
//
// A radio group (native radios: arrow keys move, Space picks, Tab leaves),
// one picture and name per icon. The icon in use carries a tick and the word
// "In use", not just a colour. Each picture is the icon's colour logo for a
// light page, swapped for its dark-page file in dark (app.css, after the
// tokens.css theme selectors). Saving sends PATCH /settings/app through the
// screen's onSave; the bar, the tab and the desktop window change at once.
import { useId, useState, type FormEvent } from 'react';
import { APP_ICON_NAMES, SettingsError, setSettingsToken, type AppIconName } from '../api';
import { APP_ICON_FILES } from '../appIcon';
import { Icon, plainError } from '../parts';

/** The one line about what can't change (spec: the installed icon stays the maker). */
export const INSTALLED_ICON_LINE =
  'The desktop window changes too on Windows and Linux; the installed app’s icon in the Finder, the Start menu, a launcher and the macOS dock stays the maker.';

interface Props {
  current: AppIconName;
  canEdit: boolean;
  onSave: (icon: AppIconName) => Promise<void>;
}

export function IconPicker({ current, canEdit, onSave }: Props) {
  const id = useId();
  const [picked, setPicked] = useState<AppIconName>(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenAsk, setTokenAsk] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [lastCurrent, setLastCurrent] = useState(current);

  // The file was read again (or saved): the picked icon follows it.
  if (current !== lastCurrent) {
    setLastCurrent(current);
    setPicked(current);
  }

  const changed = picked !== current;

  async function send() {
    setError(null);
    setSaving(true);
    try {
      await onSave(picked);
      setTokenAsk(null);
    } catch (err) {
      if (err instanceof SettingsError && err.status === 401) {
        setTokenAsk(err.problems[0]?.message ?? 'Vulcan’s server needs its token to save.');
      } else if (err instanceof SettingsError && err.status === 412) {
        // The screen read the file again and says so.
      } else {
        setError(plainError(err, 'Pick an icon, then save again.'));
      }
    } finally {
      setSaving(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (changed) void send();
  }

  function applyToken() {
    setSettingsToken(token);
    setToken('');
    void send();
  }

  return (
    <form className="icons" onSubmit={submit} aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>App icon</h2>
      <fieldset disabled={!canEdit || saving}>
        <legend className="sr">App icon</legend>
        <div className="ipk">
          {APP_ICON_NAMES.map((name) => {
            const files = APP_ICON_FILES[name];
            const inUse = name === current;
            return (
              <label key={name} className="ipc" data-in-use={inUse || undefined}>
                <input
                  type="radio"
                  name={`${id}-icon`}
                  value={name}
                  checked={picked === name}
                  onChange={() => setPicked(name)}
                  aria-describedby={inUse ? `${id}-use` : undefined}
                />
                <span className="ipp" aria-hidden="true">
                  <img className="ip-lt" src={files.light} alt="" width={96} height={96} />
                  <img className="ip-dk" src={files.dark} alt="" width={96} height={96} />
                </span>
                <span className="ipn">{files.label}</span>
                {inUse && (
                  <span className="ipu" id={`${id}-use`}>
                    <Icon name="tick" />
                    In use
                  </span>
                )}
              </label>
            );
          })}
        </div>
      </fieldset>
      <p className="ipl">{INSTALLED_ICON_LINE}</p>
      {error && (
        <p className="err" role="alert">
          <Icon name="cross" />
          <span>Not saved. {error}</span>
        </p>
      )}
      {tokenAsk && (
        <div className="note n-info" role="alert">
          <Icon name="question" />
          <div>
            <p>
              <b>Vulcan needs its token to save.</b> {tokenAsk}
            </p>
            <p>Paste it here. It is kept only until you close Vulcan.</p>
            <div className="f">
              <label className="fl" htmlFor={`${id}-token`}>
                Server token
              </label>
              <input
                className="field"
                id={`${id}-token`}
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
            </div>
            <div className="acts">
              <button className="btn" type="button" disabled={!token.trim() || saving} onClick={applyToken}>
                Use token and save
              </button>
            </div>
          </div>
        </div>
      )}
      {canEdit && (
        <div className="acts">
          <button className={`btn${changed ? ' go' : ''}`} type="submit" disabled={saving || !changed}>
            {saving ? 'Saving…' : 'Save icon'}
          </button>
        </div>
      )}
    </form>
  );
}
