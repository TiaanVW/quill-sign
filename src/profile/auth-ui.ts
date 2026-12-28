import { errorLine, h } from './dom';
import {
  createProfile,
  deleteProfile,
  importBackup,
  listProfiles,
  MIN_PASSPHRASE,
  unlockProfile,
  type ProfileSummary,
  type Session,
} from './store';
import './profile.css';

type Mode =
  { kind: 'none' } | { kind: 'unlock' | 'delete'; id: string } | { kind: 'create' | 'import' };

const field = (label: string, input: HTMLElement) =>
  h('label', { className: 'pf-field' }, h('span', null, label), input);

const password = (autocomplete: AutoFill) =>
  h('input', { type: 'password', className: 'input', required: true, autocomplete });

/** Wires a form so Enter submits, the button shows progress and thrown errors appear inline. */
function asyncForm(form: HTMLFormElement, error: HTMLElement, submit: () => Promise<void>) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    error.textContent = '';
    button.disabled = true;
    try {
      await submit();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      button.disabled = false;
    }
  });
  return form;
}

export function renderAuthScreen(
  root: HTMLElement,
  onDone: (session: Session | null) => void,
): void {
  let profiles: ProfileSummary[] = [];
  let mode: Mode = { kind: 'none' };
  const loadError = errorLine();

  const setMode = (next: Mode) => {
    mode = next;
    render();
  };
  const cancelButton = () =>
    h(
      'button',
      { type: 'button', className: 'btn', onclick: () => setMode({ kind: 'none' }) },
      'Cancel',
    );

  function unlockForm(p: ProfileSummary) {
    const pass = password('current-password');
    const error = errorLine();
    const form = asyncForm(
      h(
        'form',
        { className: 'pf-inline' },
        field(`Passphrase for ${p.name}`, pass),
        error,
        h(
          'div',
          { className: 'pf-row' },
          cancelButton(),
          h('button', { type: 'submit', className: 'btn btn-primary' }, 'Unlock'),
        ),
      ),
      error,
      async () => onDone(await unlockProfile(p.id, pass.value)),
    );
    queueMicrotask(() => pass.focus());
    return form;
  }

  function deleteConfirm(p: ProfileSummary) {
    return h(
      'div',
      { className: 'pf-inline', role: 'alert' },
      h(
        'p',
        null,
        `Delete “${p.name}”? Its saved signature and details are erased from this device.`,
      ),
      h(
        'div',
        { className: 'pf-row' },
        cancelButton(),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-danger',
            onclick: async () => {
              await deleteProfile(p.id);
              await refresh();
            },
          },
          'Delete',
        ),
      ),
    );
  }

  function createForm() {
    const name = h('input', { className: 'input', required: true, autocomplete: 'name' });
    const pass = password('new-password');
    const confirm = password('new-password');
    const error = errorLine();
    queueMicrotask(() => name.focus());
    return asyncForm(
      h(
        'form',
        { className: 'pf-inline' },
        field('Profile name', name),
        field(`Passphrase (at least ${MIN_PASSPHRASE} characters)`, pass),
        field('Confirm passphrase', confirm),
        error,
        h(
          'div',
          { className: 'pf-row' },
          cancelButton(),
          h('button', { type: 'submit', className: 'btn btn-primary' }, 'Create profile'),
        ),
      ),
      error,
      async () => {
        if (pass.value.length < MIN_PASSPHRASE)
          throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE} characters`);
        if (pass.value !== confirm.value) throw new Error('Passphrases do not match');
        onDone(await createProfile(name.value, pass.value));
      },
    );
  }

  function importForm() {
    const file = h('input', {
      type: 'file',
      className: 'input',
      accept: '.json,application/json',
      required: true,
    });
    const pass = password('current-password');
    const error = errorLine();
    return asyncForm(
      h(
        'form',
        { className: 'pf-inline' },
        field('Backup file', file),
        field('Passphrase of that profile', pass),
        error,
        h(
          'div',
          { className: 'pf-row' },
          cancelButton(),
          h('button', { type: 'submit', className: 'btn btn-primary' }, 'Import'),
        ),
      ),
      error,
      async () => onDone(await importBackup(file.files![0], pass.value)),
    );
  }

  function profileRow(p: ProfileSummary) {
    const open = mode.kind !== 'none' && 'id' in mode && mode.id === p.id ? mode.kind : null;
    return h(
      'li',
      null,
      h(
        'div',
        { className: 'pf-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn pf-profile',
            ariaExpanded: String(open === 'unlock'),
            onclick: () => setMode({ kind: 'unlock', id: p.id }),
          },
          p.name,
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-danger',
            ariaLabel: `Delete ${p.name}`,
            onclick: () => setMode({ kind: 'delete', id: p.id }),
          },
          'Delete',
        ),
      ),
      open === 'unlock' && unlockForm(p),
      open === 'delete' && deleteConfirm(p),
    );
  }

  function render() {
    root.replaceChildren(
      h(
        'div',
        { className: 'pf-auth' },
        h(
          'main',
          { className: 'pf-card' },
          h('h1', null, 'quill-sign'),
          h('p', { className: 'pf-byline' }, 'by CloudTZ'),
          h(
            'p',
            { className: 'pf-tagline' },
            'Sign documents in seconds. Everything stays on this device.',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary pf-continue',
              onclick: () => onDone(null),
            },
            'Continue without a profile',
          ),
          loadError,
          profiles.length > 0 && h('h2', null, 'Your profiles'),
          profiles.length > 0 && h('ul', { className: 'pf-list' }, ...profiles.map(profileRow)),
          mode.kind === 'create'
            ? createForm()
            : mode.kind === 'import'
              ? importForm()
              : h(
                  'div',
                  { className: 'pf-row' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn',
                      onclick: () => setMode({ kind: 'create' }),
                    },
                    'Create profile',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn',
                      onclick: () => setMode({ kind: 'import' }),
                    },
                    'Import backup',
                  ),
                ),
          h(
            'p',
            { className: 'muted pf-note' },
            'A profile only stores your signature and details on this device, encrypted with your passphrase. A forgotten passphrase cannot be recovered.',
          ),
        ),
      ),
    );
  }

  async function refresh() {
    try {
      profiles = await listProfiles();
      loadError.textContent = '';
    } catch {
      loadError.textContent =
        'Could not open local storage. Profiles are unavailable in this browser window.';
    }
    setMode({ kind: 'none' });
  }

  render();
  void refresh();
}
