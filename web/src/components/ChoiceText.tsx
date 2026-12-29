// PANT-4053: a choice (or source) in plain words, as drawn in
// .pHive/design/app-look/1-settings.html: the label, then its about line when
// the schema has one. The id it stands for stays in the title.
import type { SettingsLayerOptions } from '../api';
import { valueWords } from '../words';

export function ChoiceText({
  options,
  value
}: {
  options: SettingsLayerOptions | undefined;
  value: string;
}) {
  const w = valueWords(options, value);
  return (
    <span title={w.id ?? undefined} data-choice-id={w.id ?? undefined}>
      {w.label}
      {w.rest && ` (${w.rest})`}
      {w.about && <span className="about">{w.about}</span>}
    </span>
  );
}

/** The layer's one line under its title, when the server sent one. */
export function LayerAbout({ options }: { options: SettingsLayerOptions | undefined }) {
  return options?.about ? <p className="la">{options.about}</p> : null;
}
