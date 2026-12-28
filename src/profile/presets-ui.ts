import { FIELD_LABELS } from '../fields';
import { TEXT_FIELD_KINDS, type ImageFieldKind, type Profile, type TextFieldKind } from '../types';
import { formatDate } from './date';
import { errorLine, h, openModal } from './dom';
import { openSignaturePad } from './signature-pad';
import { exportBackup, type Session } from './store';
import './profile.css';

const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY', 'DD MMM YYYY'];

/** Drops blank values and empty custom rows before saving. */
function cleaned(p: Profile): Profile {
  const values = Object.fromEntries(
    Object.entries(p.values)
      .map(([k, v]) => [k, v?.trim()])
      .filter(([, v]) => v),
  );
  const customPresets = p.customPresets.filter((c) => c.label.trim() || c.value.trim());
  return { ...p, values, customPresets };
}

/** "My details" editor. Resolves when the dialog closes (saved or not). */
export function openPresetManager(session: Session): Promise<void> {
  const draft: Profile = structuredClone(session.profile);
  const inputs = {} as Partial<Record<TextFieldKind, HTMLInputElement | HTMLTextAreaElement>>;

  // Text details. `date` is filled with today's date at signing time, so it gets a format, not a value.
  const details = TEXT_FIELD_KINDS.filter((k) => k !== 'date').map((kind) => {
    const props = {
      className: 'input',
      value: draft.values[kind] ?? '',
      oninput: () => (draft.values[kind] = input.value),
    };
    const input = kind === 'address' ? h('textarea', { ...props, rows: 3 }) : h('input', props);
    inputs[kind] = input;
    return h(
      'label',
      { className: `pf-field${kind === 'address' ? ' pf-wide' : ''}` },
      h('span', null, FIELD_LABELS[kind]),
      input,
    );
  });
  // Nice-to-have: split a full name into first/last when those are still empty.
  inputs.fullName!.addEventListener('change', () => {
    const parts = inputs.fullName!.value.trim().split(/\s+/);
    if (parts.length < 2 || inputs.firstName!.value || inputs.lastName!.value) return;
    inputs.firstName!.value = draft.values.firstName = parts.slice(0, -1).join(' ');
    inputs.lastName!.value = draft.values.lastName = parts.at(-1)!;
  });

  const formats = DATE_FORMATS.includes(draft.dateFormat)
    ? DATE_FORMATS
    : [draft.dateFormat, ...DATE_FORMATS];
  const dateSelect = h(
    'select',
    { className: 'input', onchange: () => (draft.dateFormat = dateSelect.value) },
    ...formats.map((f) =>
      h(
        'option',
        { value: f, selected: f === draft.dateFormat },
        `${f}  (${formatDate(new Date(), f)})`,
      ),
    ),
  );

  // Signatures & initials
  const gallery = h('div', { className: 'pf-gallery' });
  const renderGallery = () =>
    gallery.replaceChildren(
      ...draft.signatures.map((s) =>
        h(
          'figure',
          { className: 'pf-thumb' },
          h('img', {
            src: s.dataUrl,
            alt: s.kind === 'initials' ? 'Saved initials' : 'Saved signature',
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger',
              ariaLabel: `Delete ${s.kind}`,
              onclick: () => {
                draft.signatures = draft.signatures.filter((x) => x !== s);
                renderGallery();
              },
            },
            '×',
          ),
        ),
      ),
    );
  const addImage = (kind: ImageFieldKind) => async () => {
    const typed = kind === 'initials' ? draft.values.initialsText : draft.values.fullName;
    const dataUrl = await openSignaturePad(kind, typed);
    if (!dataUrl) return;
    draft.signatures.push({ id: crypto.randomUUID(), kind, dataUrl });
    renderGallery();
  };

  // Custom presets
  const customList = h('div', { className: 'pf-custom' });
  const renderCustom = () =>
    customList.replaceChildren(
      ...draft.customPresets.map((c) =>
        h(
          'div',
          { className: 'pf-row' },
          h('input', {
            className: 'input',
            placeholder: 'Label',
            ariaLabel: 'Label',
            value: c.label,
            oninput: (e) => (c.label = (e.target as HTMLInputElement).value),
          }),
          h('input', {
            className: 'input',
            placeholder: 'Value',
            ariaLabel: 'Value',
            value: c.value,
            oninput: (e) => (c.value = (e.target as HTMLInputElement).value),
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger',
              ariaLabel: `Remove ${c.label || 'preset'}`,
              onclick: () => {
                draft.customPresets = draft.customPresets.filter((x) => x !== c);
                renderCustom();
              },
            },
            '×',
          ),
        ),
      ),
    );

  const error = errorLine();
  const save = () => session.save(cleaned(draft));
  const download = async () => {
    error.textContent = '';
    try {
      await save(); // the backup holds what is stored, so store the current edits first
      const url = URL.createObjectURL(await exportBackup(session));
      h('a', { href: url, download: `quill-sign-${draft.name}.backup.json` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      error.textContent = e instanceof Error ? e.message : String(e);
    }
  };

  const form = h(
    'form',
    { className: 'pf-presets' },
    h('h2', null, 'My details'),
    h(
      'p',
      { className: 'muted' },
      'Used to fill in documents. Stored encrypted on this device only.',
    ),
    h('div', { className: 'pf-grid' }, ...details),
    h('label', { className: 'pf-field' }, h('span', null, 'Date format'), dateSelect),
    h('h3', null, 'Signatures & initials'),
    gallery,
    h(
      'div',
      { className: 'pf-row' },
      h(
        'button',
        { type: 'button', className: 'btn', onclick: addImage('signature') },
        '+ Signature',
      ),
      h(
        'button',
        { type: 'button', className: 'btn', onclick: addImage('initials') },
        '+ Initials',
      ),
    ),
    h('h3', null, 'Custom fields'),
    customList,
    h(
      'button',
      {
        type: 'button',
        className: 'btn',
        onclick: () => {
          draft.customPresets.push({ id: crypto.randomUUID(), label: '', value: '' });
          renderCustom();
          customList.querySelector<HTMLInputElement>('.pf-row:last-child input')?.focus();
        },
      },
      '+ Custom field',
    ),
    error,
    h(
      'div',
      { className: 'modal-actions' },
      h(
        'button',
        { type: 'button', className: 'btn pf-left', onclick: download },
        'Download backup',
      ),
      h('button', { type: 'button', className: 'btn', onclick: () => dialog.close() }, 'Cancel'),
      h('button', { type: 'submit', className: 'btn btn-primary' }, 'Save'),
    ),
  );
  renderGallery();
  renderCustom();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await save();
      dialog.close();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : String(err);
    }
  });

  const dialog = openModal(form);
  dialog.classList.add('pf-presets-dialog');
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve()));
}
