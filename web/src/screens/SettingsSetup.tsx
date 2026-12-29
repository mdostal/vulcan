// vs-14: first-run setup, routed at "/settings/setup" (App.tsx). Look:
// .pHive/design/app-look/2-setup.html (set picker), 2b-setup-step.html (a walk
// step) and 2c-setup-review.html (review).
//
// Reads GET /settings (the target path, the layer options and whether an
// owner file already exists) and GET /settings/sets (the two shipped sets and
// their walk steps). GET /settings/differences is read alongside, without
// waiting on it, for the walk's "Seen in N repos" hint; if it fails or is
// slow the hint simply isn't shown. Pick a set, walk its layers, and the review's Save sends
// everything once to POST /settings/init, which writes through the same lib
// function as `vulcan settings init` (S-11). Nothing is written before that:
// leaving early leaves no file. While the walk holds answers, in-app links
// and closing the tab ask first; there is no draft in v1.
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  getSettings,
  getSettingsDifferences,
  getSettingsSets,
  postSettingsInit,
  type Settings as SettingsBody,
  type SettingsChoiceCounts,
  type SettingsRecord,
  type SettingsSet
} from '../api';
import { SetCompare, SetPicker, setLabel } from '../components/SetPicker';
import { Walk } from '../components/Walk';
import { Band, Icon, Waiting, plainError } from '../parts';

export const LEAVE_QUESTION = 'Leave setup? Your answers are not saved and no settings file is written.';

/** Ask before an in-app link or a tab close throws the walk's answers away. */
function useLeaveGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    function onClick(event: MouseEvent) {
      const target = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!target || event.defaultPrevented) return;
      if (!window.confirm(LEAVE_QUESTION)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [active]);
}

export function SettingsSetup() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<SettingsBody | null>(null);
  const [sets, setSets] = useState<SettingsSet[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [walking, setWalking] = useState(false);
  const [reviewFirst, setReviewFirst] = useState(false);
  const [fleet, setFleet] = useState<SettingsChoiceCounts | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, list] = await Promise.all([getSettings(), getSettingsSets()]);
      setSettings(s);
      setSets(list);
      setPicked((p) => p ?? list[0]?.name ?? null);
      setLoadError(null);
    } catch (err) {
      setLoadError(plainError(err, 'Try again.'));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The fleet hint is only a hint: a failed read leaves the counts unknown.
  useEffect(() => {
    let live = true;
    getSettingsDifferences()
      .then((d) => {
        if (live) setFleet(d.choice_counts ?? null);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useLeaveGuard(walking);

  async function save(set: string, layers: Record<string, SettingsRecord>) {
    await postSettingsInit(set, layers);
    setWalking(false);
    navigate('/settings');
  }

  if (loadError) {
    return (
      <>
        <Band>
          <h1>Set up settings</h1>
        </Band>
        <div className="in body">
          <div className="note n-error" role="alert">
            <Icon name="cross" />
            <div>
              <p>
                <b>Setup could not start.</b> {loadError}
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

  if (!settings || !sets) {
    return (
      <div className="in body">
        <Waiting testId="setup-loading">Reading the sets…</Waiting>
      </div>
    );
  }

  if (settings.exists) {
    return (
      <>
        <Band>
          <h1>Set up settings</h1>
        </Band>
        <div className="in body">
          <div className="note n-info" role="status">
            <Icon name="question" />
            <div>
              <p>
                <b>You already have a settings file.</b> Setup only makes a new one, so it is not shown. Change your layers in
                Settings.
              </p>
              <div className="acts">
                <Link className="btn go" to="/settings">
                  Go to Settings
                </Link>
              </div>
            </div>
          </div>
        </div>
      </>
    );
  }

  const set = sets.find((s) => s.name === picked) ?? null;

  if (walking && set) {
    return (
      <div className="setup">
        <Walk
          key={set.name}
          set={set}
          options={settings.options}
          fleet={fleet}
          path={settings.shown_path ?? settings.path}
          startOnReview={reviewFirst}
          onBack={() => setWalking(false)}
          onSave={(layers) => save(set.name, layers)}
        />
      </div>
    );
  }

  return (
    <div className="setup">
      <Band>
        <h1>Set up settings</h1>
        <p className="say">
          Pick a set to start from. Then go through its {set?.steps.length ?? sets[0]?.steps.length ?? 0} layers: keep
          each choice, change it or skip it. Nothing is saved until the end.
        </p>
      </Band>
      <div className="in body">
        <form
          className="over"
          onSubmit={(event) => {
            event.preventDefault();
            if (!set) return;
            setReviewFirst(false);
            setWalking(true);
          }}
        >
          <SetPicker sets={sets} value={picked} onChange={setPicked} />
          <div className="acts sets-acts">
            <button className="btn go" type="submit" disabled={!set}>
              {set ? `Continue with ${setLabel(set.name)}` : 'Pick a set'}
            </button>
            {set && (
              <button
                className="btn"
                type="button"
                aria-describedby="allh"
                onClick={() => {
                  setReviewFirst(true);
                  setWalking(true);
                }}
              >
                Review all {set.steps.length} now
              </button>
            )}
            <Link className="btn txt" to="/settings">
              Leave
            </Link>
            <p className="hint" id="allh">
              Step by step, or all {set?.steps.length ?? 0} on one page. Neither saves anything: that is the last button of
              the review.
            </p>
          </div>
        </form>
        {sets.length > 1 && <SetCompare sets={sets} />}
      </div>
    </div>
  );
}
