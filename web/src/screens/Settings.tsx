// vs-13: the owner-wide settings screen, routed at "/settings" (App.tsx).
// Look: .pHive/design/app-look/1-settings.html. Every layer, title, choice
// list and strictness value comes from GET /settings (server/settings-routes.mjs,
// vs-12); the app keeps no list of layers, so a 17th layer on the server is a
// 17th row here.
//
// Saves go one layer at a time through PATCH /settings/layers/:layer with the
// last ETag as If-Match. A 412 means the file changed on disk: the screen
// reads it again and says so. The server's answer row replaces the row; when
// the new ETag header can't be read (a cross-origin Tauri fetch), the screen
// reads the file again for it.
//
// vs-21: an "App icon" section above the layers picks the maker or the
// furnace (PATCH /settings/app, same ETag). It is the app's own preference,
// never a layer, so it is not in the layer count.
//
// PANT-4054: the rack, the Blocking and Not chosen panels and the "N other
// repos differ" line sit over the list, as drawn. The rack and Not chosen
// come from GET /settings; Blocking, the line and each row's mark from
// GET /settings/differences. When that one can't be read the screen still
// works: the marks and panels it feeds are left out.
import { setLabel } from '../components/SetPicker';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  getSettings,
  getSettingsDifferences,
  patchAppIcon,
  patchSettingsLayer,
  type AppIconName,
  SettingsError,
  type Settings as SettingsBody,
  type SettingsDifferences as DifferencesBody,
  type SettingsLayer,
  type SettingsLayerChange,
  type SettingsLayerOptions
} from '../api';
import { useAppIcon } from '../appIcon';
import { IconPicker } from '../components/IconPicker';
import { LayerRack } from '../components/LayerRack';
import { LayerRow } from '../components/LayerRow';
import { SettingsSummary } from '../components/SettingsSummary';
import { layerFlags, summaryOf } from '../differences';
import { Band, Icon, Waiting, plainError } from '../parts';

const ALL_STRICTNESS: SettingsLayerOptions['strictness'] = [
  'required',
  'preferred',
  'allowed',
  'off'
];

/** A layer the server sent no options for still shows; it just has no choice list. */
function fallbackOptions(row: SettingsLayer): SettingsLayerOptions {
  return {
    layer: row.layer,
    title: row.title,
    keyless: false,
    choices: null,
    sources: null,
    strictness: ALL_STRICTNESS,
    details: null
  };
}

function countLine(layers: SettingsLayer[]): string {
  const open = layers.filter((l) => l.open).length;
  const off = layers.filter((l) => !l.open && l.strictness === 'off').length;
  const chosen = layers.length - open - off;
  const parts = [`${chosen} chosen`];
  if (off) parts.push(`${off} off`);
  if (open) parts.push(`${open} not chosen`);
  return `${layers.length} ${layers.length === 1 ? 'layer' : 'layers'}: ${parts.join(', ')}.`;
}

export function Settings() {
  const [settings, setSettings] = useState<SettingsBody | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [said, setSaid] = useState('');
  const [differences, setDifferences] = useState<DifferencesBody | null>(null);
  const { setIcon } = useAppIcon();

  const load = useCallback(async () => {
    try {
      const next = await getSettings();
      setSettings(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(plainError(err, 'Try again.'));
    }
  }, []);

  useEffect(() => {
    void load();
    // The summary is a nicety: the layers work without it.
    getSettingsDifferences().then(setDifferences, () => setDifferences(null));
  }, [load]);

  const flags = useMemo(() => (differences ? layerFlags(differences) : new Map()), [differences]);
  const summary = useMemo(() => (differences ? summaryOf(differences) : null), [differences]);

  async function saveLayer(layer: string, change: SettingsLayerChange) {
    if (!settings?.etag)
      throw new SettingsError(409, [
        { path: '', rule: 'no-owner-file', message: 'There is no settings file to change yet.' }
      ]);
    setNotice(null);
    try {
      const result = await patchSettingsLayer(layer, change, settings.etag);
      setSettings(
        (s) =>
          s && {
            ...s,
            etag: result.etag ?? s.etag,
            layers: s.layers.map((l) => (l.layer === layer ? result.row : l))
          }
      );
      setSaid(`Saved ${result.row.title}.`);
      if (!result.etag) await load();
    } catch (err) {
      if (err instanceof SettingsError && err.status === 412) {
        await load();
        setNotice(
          'The settings file changed outside this screen, so Vulcan read it again. Check the layer and make your change again.'
        );
      }
      throw err;
    }
  }

  async function saveIcon(icon: AppIconName) {
    if (!settings?.etag) throw new SettingsError(409, [{ path: '', rule: 'no-owner-file', message: 'There is no settings file to change yet.' }]);
    setNotice(null);
    try {
      const result = await patchAppIcon(icon, settings.etag);
      const etag = result.etag ?? `"${result.sha256}"`;
      setSettings((s) => s && { ...s, etag, app: { icon: result.icon, icons: result.icons } });
      setIcon(result.icon);
      setSaid(`Saved. The app icon is now ${result.icon === 'maker' ? 'the maker' : 'the furnace'}.`);
    } catch (err) {
      if (err instanceof SettingsError && err.status === 412) {
        await load();
        setNotice('The settings file changed outside this screen, so Vulcan read it again. Pick the icon and save again.');
      }
      throw err;
    }
  }

  if (loadError) {
    return (
      <>
        <Band>
          <h1>Settings</h1>
        </Band>
        <div className="in body">
          <div className="note n-error" role="alert">
            <Icon name="cross" />
            <div>
              <p>
                <b>Settings could not be read.</b> {loadError}
              </p>
              <div className="acts">
                <button className="btn" type="button" onClick={() => void load()}>
                  Try again
                </button>
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (!settings) {
    return (
      <div className="in body">
        <Waiting testId="settings-loading">Reading settings…</Waiting>
      </div>
    );
  }

  const options = new Map(settings.options.map((o) => [o.layer, o]));
  const canEdit = settings.exists && settings.writable;

  return (
    <>
      <Band>
        <div className="bh">
          <div>
            <h1>Settings</h1>
            <p className="say">How every repo is made. You say it once, layer by layer.</p>
          </div>
          <dl className="facts">
            <div>
              <dt>File</dt>
              {settings.exists ? (
                <dd className="mono" title={settings.path}>
                  {settings.shown_path ?? settings.path}
                </dd>
              ) : (
                <dd>None yet</dd>
              )}
            </div>
            {settings.base && (
              <div>
                <dt>Based on</dt>
                <dd>{setLabel(settings.base)}</dd>
              </div>
            )}
          </dl>
        </div>
        <p className="count">{countLine(settings.layers)}</p>
      </Band>
      <div className="in body">
        <LayerRack
          cells={settings.layers.map((l) => ({
            layer: l.layer,
            title: l.title,
            strictness: l.open ? null : l.strictness,
            flag: flags.get(l.layer)
          }))}
        />
        <SettingsSummary layers={settings.layers} summary={summary} />
        {!settings.exists && (
          <div className="note n-info" role="status">
            <Icon name="question" />
            <div>
              <p>
                <b>No settings file yet.</b> There is no file at{' '}
                <span className="mono">{settings.shown_path ?? settings.path}</span>, so these are
                the shipped settings{settings.base ? `, ${setLabel(settings.base)}` : ''}. To change
                them, set up your own file first: pick a set and go through its layers.
              </p>
              <div className="acts">
                <Link className="btn go" to="/settings/setup">
                  Set up settings
                </Link>
              </div>
              <p className="hint">Or in a terminal:</p>
              <pre className="cmd">
                <code>vulcan settings init</code>
              </pre>
            </div>
          </div>
        )}
        {settings.exists && !settings.writable && (
          <div className="note n-info" role="status">
            <Icon name="question" />
            <div>
              <p>
                <b>Read-only.</b> Vulcan can read this file but not write it, so the layers are
                shown without Edit.
              </p>
            </div>
          </div>
        )}
        {notice && (
          <div className="note n-info" role="alert">
            <Icon name="question" />
            <div>
              <p>{notice}</p>
            </div>
          </div>
        )}
        <p className="sr" role="status" aria-live="polite">
          {said}
        </p>
        <IconPicker current={settings.app?.icon ?? 'maker'} canEdit={canEdit} onSave={saveIcon} />
        <section aria-labelledby="lh">
          <h2 id="lh">Layers</h2>
          <ol role="list" className="layers">
            {settings.layers.map((row) => (
              <LayerRow
                key={row.layer}
                row={row}
                options={options.get(row.layer) ?? fallbackOptions(row)}
                canEdit={canEdit}
                onSave={saveLayer}
                flag={flags.get(row.layer)}
              />
            ))}
          </ol>
        </section>
      </div>
    </>
  );
}
