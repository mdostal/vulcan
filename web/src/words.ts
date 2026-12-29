// PANT-4053: the plain words for a layer's choices, sources and details.
// Every word comes from GET /settings's options (lib/settings.mjs's LAYERS);
// nothing here keeps its own copy. An id the server sent no words for is
// shown as itself, so an older server still works.
import type { ChoiceWords, SettingsLayerOptions } from './api';

/** The words for one choice or source id of a layer. */
export function choiceWords(options: SettingsLayerOptions | undefined, id: string): ChoiceWords {
  const words =
    options?.labels && Object.hasOwn(options.labels, id) ? options.labels[id] : undefined;
  return words ?? { label: id };
}

/** A detail key's label: the server's, else the key in plain case. */
export function detailLabel(options: SettingsLayerOptions | undefined, key: string): string {
  const label = options?.details?.[key]?.label;
  if (label) return label;
  const words = key.replace(/_/g, ' ');
  return words[0].toUpperCase() + words.slice(1);
}

/** A detail value in words: yes/no for a boolean, the server's label for an enum value. */
export function detailValue(
  options: SettingsLayerOptions | undefined,
  key: string,
  value: string | boolean
): string {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const labels = options?.details?.[key]?.labels;
  return labels && Object.hasOwn(labels, value) ? labels[value].label : value;
}

/** "Pull requests: One commit each · Review depth: Standard". */
export function detailsText(
  options: SettingsLayerOptions | undefined,
  details: Record<string, string | boolean>
): string {
  return Object.entries(details)
    .map(([k, v]) => `${detailLabel(options, k)}: ${detailValue(options, k, v)}`)
    .join(' · ');
}

/**
 * A value as the server writes it in a row (lib/settings.mjs's layerRow and
 * the differences report): a choice id, "source X", "source X (refs: a, b)",
 * "X (key value, key value)" or "open". Known ids become their labels; the
 * rest is kept as it came. `id` is the bare choice or source id, if any.
 */
export function valueWords(
  options: SettingsLayerOptions | undefined,
  value: string
): { label: string; about?: string; id: string | null; rest: string } {
  const m = /^(?:source )?(\S+)(?: \((.*)\))?$/.exec(value);
  if (!m || value === 'open' || !options) return { label: value, id: null, rest: '' };
  const [, id, inside] = m;
  const known = options.labels && Object.hasOwn(options.labels, id);
  if (!known) return { label: value, id: null, rest: '' };
  const words = choiceWords(options, id);
  let rest = '';
  if (inside !== undefined) {
    if (inside.startsWith('refs: ')) rest = `refs: ${inside.slice(6)}`;
    else {
      const pairs = inside.split(', ').map((p) => /^(\S+) (.*)$/.exec(p));
      rest = pairs.every((p) => p && options.details && Object.hasOwn(options.details, p[1]))
        ? pairs
            .map(
              (p) =>
                `${detailLabel(options, p![1])}: ${detailValue(options, p![1], p![2] === 'true' ? true : p![2] === 'false' ? false : p![2])}`
            )
            .join(' · ')
        : inside;
    }
  }
  return { ...words, id, rest };
}
