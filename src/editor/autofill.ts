import { FIELD_LABELS } from '../fields';
import { formatDate } from '../profile/date';
import { TEXT_LINE_HEIGHT, baselineOffset } from '../export/geometry';
import type { DetectedField, NewPlacement, Profile, TextFieldKind } from '../types';
import './editor.css';

export type AutofillValue =
  { type: 'text'; text: string } | { type: 'image'; dataUrl: string } | { type: 'check' };

export interface AutofillSuggestion {
  field: DetectedField;
  /** null = we have nothing for it. */
  value: AutofillValue | null;
}

/** Profile text values with names/initials derived from each other where missing. */
function textValues(profile: Profile | null, today: Date): Partial<Record<TextFieldKind, string>> {
  const v = { ...profile?.values };
  const fullName = v.fullName?.trim() || [v.firstName, v.lastName].filter(Boolean).join(' ').trim();
  const parts = fullName.split(/\s+/).filter(Boolean);
  v.fullName = fullName;
  v.firstName ||= parts[0];
  if (parts.length > 1) v.lastName ||= parts.at(-1);
  v.initialsText ||= parts.map((p) => p[0].toUpperCase()).join('');
  v.date = formatDate(today, profile?.dateFormat || 'YYYY-MM-DD');
  return v;
}

export function buildAutofill(
  fields: DetectedField[],
  profile: Profile | null,
  today: Date,
): AutofillSuggestion[] {
  const values = textValues(profile, today);
  return fields.map((field) => {
    const { kind } = field;
    if (kind === 'signature' || kind === 'initials') {
      const sig = profile?.signatures.find((s) => s.kind === kind);
      return { field, value: sig ? { type: 'image', dataUrl: sig.dataUrl } : null };
    }
    const text = kind === 'text' ? '' : values[kind]?.trim();
    return { field, value: text ? { type: 'text', text } : null };
  });
}

/** Approximate Helvetica advance width per character, in em. */
const AVG_CHAR_EM = 0.55;

/**
 * Fit a suggestion into its field rect. Text sits on the field's bottom edge
 * (the line); images are bottom-aligned and kept to aspect ratio when
 * `imageSize` is known, otherwise height = rect height and width = 3x height.
 */
export function suggestionToPlacement(
  s: AutofillSuggestion,
  imageSize?: { width: number; height: number },
): NewPlacement | null {
  const { value, field } = s;
  if (!value) return null;
  const r = field.rect;
  const page = field.page;
  const bottom = r.y + r.height;

  if (value.type === 'text') {
    const fit = r.width / Math.max(1, value.text.length * AVG_CHAR_EM);
    const fontSize = Math.max(6, Math.min(r.height * 0.75, 12, fit));
    const height = fontSize * TEXT_LINE_HEIGHT;
    const baseline = bottom - fontSize * 0.15;
    const width = Math.min(r.width, value.text.length * AVG_CHAR_EM * fontSize);
    return {
      type: 'text',
      page,
      text: value.text,
      fontSize,
      rect: { x: r.x, y: baseline - baselineOffset(height, fontSize), width, height },
    };
  }
  if (value.type === 'image') {
    let height = r.height;
    let width = Math.min(height * 3, r.width);
    if (imageSize && imageSize.width > 0 && imageSize.height > 0) {
      const k = Math.min(r.width / imageSize.width, r.height / imageSize.height);
      width = imageSize.width * k;
      height = imageSize.height * k;
    }
    return {
      type: 'image',
      page,
      dataUrl: value.dataUrl,
      rect: { x: r.x, y: bottom - height, width, height },
    };
  }
  const size = Math.min(r.width, r.height);
  return {
    type: 'check',
    page,
    rect: {
      x: r.x + (r.width - size) / 2,
      y: r.y + (r.height - size) / 2,
      width: size,
      height: size,
    },
  };
}

const isImageKind = (f: DetectedField) => f.kind === 'signature' || f.kind === 'initials';

/** Review modal. Resolves with the accepted suggestions (edited values applied), [] on cancel. */
export function openAutofillReview(
  suggestions: AutofillSuggestion[],
): Promise<AutofillSuggestion[]> {
  const dialog = document.createElement('dialog');
  dialog.className = 'modal q-autofill';
  const form = document.createElement('form');
  form.method = 'dialog';
  const title = document.createElement('h2');
  title.textContent = `Found ${suggestions.length} field${suggestions.length === 1 ? '' : 's'}`;
  const list = document.createElement('ul');
  list.className = 'q-autofill-list';

  const rows = suggestions.map((s) => {
    const li = document.createElement('li');
    const box = Object.assign(document.createElement('input'), {
      type: 'checkbox',
      checked: s.value !== null,
    });
    const label = document.createElement('label');
    label.className = 'q-autofill-label';
    label.append(box, ` ${FIELD_LABELS[s.field.kind]} `);
    const page = document.createElement('span');
    page.className = 'muted';
    page.textContent = `p. ${s.field.page + 1}`;
    label.append(page);

    const preview = document.createElement('div');
    preview.className = 'q-autofill-value';
    let input: HTMLInputElement | null = null;
    if (s.value?.type === 'image') {
      const img = Object.assign(document.createElement('img'), {
        src: s.value.dataUrl,
        alt: 'Saved signature',
      });
      preview.append(img);
    } else if (s.value?.type === 'check') {
      preview.textContent = '✓';
    } else if (!isImageKind(s.field)) {
      // Text fields stay editable even when we have no value: typing opts in.
      input = Object.assign(document.createElement('input'), {
        className: 'input',
        value: s.value?.type === 'text' ? s.value.text : '',
        placeholder: 'Type a value',
      });
      input.setAttribute('aria-label', `${FIELD_LABELS[s.field.kind]} value`);
      input.addEventListener('input', () => (box.checked = input!.value.trim() !== ''));
      preview.append(input);
    } else {
      box.disabled = true;
      preview.className += ' muted';
      preview.textContent = 'No saved signature';
    }
    li.append(label, preview);
    list.append(li);
    return { s, box, input };
  });

  const actions = document.createElement('div');
  actions.className = 'modal-actions';
  const cancel = Object.assign(document.createElement('button'), {
    className: 'btn',
    value: 'cancel',
    textContent: 'Cancel',
  });
  const fill = Object.assign(document.createElement('button'), {
    className: 'btn btn-primary',
    value: 'fill',
    textContent: 'Fill selected',
  });
  actions.append(cancel, fill);
  form.append(title, list, actions);
  dialog.append(form);
  document.body.append(dialog);

  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (dialog.returnValue !== 'fill') return resolve([]);
      const accepted: AutofillSuggestion[] = [];
      for (const { s, box, input } of rows) {
        const text = input?.value.trim();
        const value: AutofillValue | null = input
          ? text
            ? { type: 'text', text }
            : null
          : s.value;
        if (box.checked && value) accepted.push({ field: s.field, value });
      }
      resolve(accepted);
    });
    dialog.showModal();
    fill.focus();
  });
}
