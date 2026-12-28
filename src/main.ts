import './styles.css';
import './app.css';
import { loadDocument } from './pdf/load';
import { detectFields } from './detect/detect';
import { createEditor, type Editor, type PlacementTemplate } from './editor/editor';
import {
  buildAutofill,
  openAutofillReview,
  suggestionToPlacement,
  type AutofillSuggestion,
} from './editor/autofill';
import { downloadBlob, exportDocument } from './export/export';
import { TEXT_LINE_HEIGHT } from './export/geometry';
import { renderAuthScreen } from './profile/auth-ui';
import { openPresetManager } from './profile/presets-ui';
import { openSignaturePad } from './profile/signature-pad';
import { formatDate } from './profile/date';
import type { Session } from './profile/store';
import type { DetectedField, ExportFormat, ImageFieldKind, LoadedDoc, Profile } from './types';

const ACCEPT = 'application/pdf,image/png,image/jpeg';
const root = document.querySelector<HTMLDivElement>('#app')!;

let session: Session | null = null;
/** Signatures drawn without a profile live only in memory for this tab. */
const guestSignatures: Partial<Record<ImageFieldKind, string>> = {};
let current: { doc: LoadedDoc; editor: Editor; fields: DetectedField[] } | null = null;

/** Tiny element helper: h('button', { class: 'btn', onclick }, 'Label'). */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value as EventListener);
    else if (value !== undefined && value !== false) el.setAttribute(key, String(value));
  }
  el.append(...children);
  return el;
}

function toast(message: string, kind: 'info' | 'error' = 'info'): void {
  const el = h('div', { class: `toast toast-${kind}`, role: 'status' }, message);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

function profile(): Profile | null {
  return session?.profile ?? null;
}

// ---------------------------------------------------------------- screens

function showAuth(): void {
  closeDocument();
  root.replaceChildren();
  renderAuthScreen(root, (s) => {
    session = s;
    showHome();
  });
}

function header(...center: Node[]): HTMLElement {
  const account = session
    ? [
        h(
          'button',
          { class: 'btn', onclick: () => session && openPresetManager(session) },
          'My details',
        ),
        h(
          'button',
          { class: 'btn', onclick: lockProfile, title: 'Lock profile' },
          `🔒 ${session.profile.name}`,
        ),
      ]
    : [h('button', { class: 'btn', onclick: showAuth }, 'Sign in to save details')];
  return h(
    'header',
    { class: 'topbar' },
    h('div', { class: 'brand' }, h('img', { src: './favicon.svg', alt: '' }), 'quill-sign'),
    h('div', { class: 'topbar-center' }, ...center),
    h('div', { class: 'topbar-right' }, ...account),
  );
}

function lockProfile(): void {
  if (current && current.editor.getPlacements().length && !confirmDiscard()) return;
  session?.lock();
  session = null;
  showAuth();
}

function confirmDiscard(): boolean {
  // ponytail: native confirm for the one destructive prompt; swap for a dialog if it grows.
  return window.confirm('Discard the document you are signing?');
}

function showHome(): void {
  closeDocument();
  const input = h('input', { type: 'file', accept: ACCEPT, hidden: true }) as HTMLInputElement;
  input.addEventListener('change', () => input.files?.[0] && openFile(input.files[0]));
  const drop = h(
    'button',
    { class: 'dropzone', onclick: () => input.click() },
    h('strong', {}, 'Drop a PDF or image here'),
    h('span', { class: 'muted' }, 'or click to choose a file'),
  );
  const greeting = session
    ? `Hi ${session.profile.name}, ready to sign.`
    : 'Sign anything. No sign-up, no paywall.';
  root.replaceChildren(
    header(),
    h(
      'main',
      { class: 'home' },
      h('h1', {}, greeting),
      h(
        'p',
        { class: 'muted' },
        'Files never leave your device. We find the blanks, you click once.',
      ),
      drop,
      input,
    ),
  );
}

async function openFile(file: File): Promise<void> {
  let doc: LoadedDoc;
  try {
    doc = await loadDocument(file);
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Could not open that file.', 'error');
    return;
  }
  closeDocument();
  showEditor(doc);
}

function closeDocument(): void {
  current?.editor.destroy();
  current?.doc.destroy();
  current = null;
}

// ---------------------------------------------------------------- editor screen

function showEditor(doc: LoadedDoc): void {
  const stage = h('div', { class: 'stage' });
  const banner = h('div', { class: 'banner', hidden: true });
  const format = h(
    'select',
    { class: 'input format', 'aria-label': 'Download format' },
    h('option', { value: 'pdf' }, 'PDF'),
    h('option', { value: 'docx' }, 'Word (.docx)'),
    h('option', { value: 'png' }, 'PNG image'),
    h('option', { value: 'jpg' }, 'JPG image'),
  ) as HTMLSelectElement;

  const tool = (label: string, title: string, onclick: () => void) =>
    h('button', { class: 'btn tool', title, onclick }, label);

  const toolbar = h(
    'div',
    { class: 'toolbar' },
    tool('✍️ Signature', 'Place your signature', () => placeImage('signature')),
    tool('Initials', 'Place your initials', () => placeImage('initials')),
    tool('T Text', 'Add text', () =>
      place({ type: 'text', text: '', fontSize: 12, width: 160, height: 12 * TEXT_LINE_HEIGHT }),
    ),
    tool('📅 Date', "Add today's date", () =>
      place({
        type: 'text',
        text: today(),
        fontSize: 12,
        width: 90,
        height: 12 * TEXT_LINE_HEIGHT,
      }),
    ),
    tool('✓', 'Add a check mark', () => place({ type: 'check', width: 14, height: 14 })),
    h('span', { class: 'sep' }),
    tool('↶', 'Undo (Ctrl/Cmd+Z)', () => editor.undo()),
    tool('↷', 'Redo (Shift+Ctrl/Cmd+Z)', () => editor.redo()),
    tool('−', 'Zoom out', () => editor.setZoom(editor.getZoom() / 1.2)),
    tool('+', 'Zoom in', () => editor.setZoom(editor.getZoom() * 1.2)),
  );

  const download = h('button', { class: 'btn btn-primary' }, 'Download');
  download.addEventListener('click', async () => {
    download.disabled = true;
    try {
      const files = await exportDocument(doc, editor.getPlacements(), format.value as ExportFormat);
      files.forEach((f) => downloadBlob(f.blob, f.filename));
    } catch (err) {
      console.error(err);
      toast('Export failed. ' + (err instanceof Error ? err.message : ''), 'error');
    } finally {
      download.disabled = false;
    }
  });

  root.replaceChildren(
    header(
      h(
        'button',
        {
          class: 'btn',
          onclick: () => (!editor.getPlacements().length || confirmDiscard()) && showHome(),
        },
        '← Close',
      ),
      h('span', { class: 'filename', title: doc.name }, doc.name),
      format,
      download,
    ),
    toolbar,
    banner,
    stage,
  );

  const editor = createEditor(stage, doc, { onFieldClick: fillField });
  const fields = detectFields(doc);
  editor.setDetectedFields(fields);
  current = { doc, editor, fields };
  offerAutofill(banner, fields);

  function place(t: PlacementTemplate): void {
    editor.setPendingPlacement(t);
    toast('Click on the page where it should go. Esc cancels.');
  }

  async function placeImage(kind: ImageFieldKind): Promise<void> {
    const dataUrl = await getSignature(kind);
    if (dataUrl)
      place({
        type: 'image',
        dataUrl,
        ...(await imageBox(dataUrl, kind === 'signature' ? 40 : 24)),
      });
  }
}

function offerAutofill(banner: HTMLElement, fields: DetectedField[]): void {
  if (!fields.length) return;
  const fillable = buildAutofill(fields, profile(), new Date()).filter((s) => s.value);
  const message = fillable.length
    ? `Found ${fields.length} field${fields.length > 1 ? 's' : ''} — ${fillable.length} can be filled for you.`
    : `Found ${fields.length} field${fields.length > 1 ? 's' : ''}. Click a highlighted box to fill it.`;
  banner.replaceChildren(h('span', {}, message));
  if (fillable.length)
    banner.append(
      h(
        'button',
        { class: 'btn btn-primary', onclick: () => runAutofill(banner) },
        'Review & autofill',
      ),
    );
  else if (!session)
    banner.append(
      h('button', { class: 'btn', onclick: showAuth }, 'Save your details for next time'),
    );
  banner.append(
    h(
      'button',
      { class: 'btn', 'aria-label': 'Dismiss', onclick: () => (banner.hidden = true) },
      '✕',
    ),
  );
  banner.hidden = false;
}

async function runAutofill(banner: HTMLElement): Promise<void> {
  if (!current) return;
  const accepted = await openAutofillReview(buildAutofill(current.fields, profile(), new Date()));
  for (const s of accepted) await applySuggestion(s);
  if (accepted.length) {
    banner.hidden = true;
    toast(
      `Filled ${accepted.length} field${accepted.length > 1 ? 's' : ''}. Drag anything to adjust.`,
    );
  }
}

/** Clicking a highlighted field fills it from the profile, or asks for the value. */
async function fillField(field: DetectedField): Promise<void> {
  if (!current) return;
  const [suggestion] = buildAutofill([field], profile(), new Date());
  if (suggestion.value) return applySuggestion(suggestion);
  if (field.kind === 'signature' || field.kind === 'initials') {
    const dataUrl = await getSignature(field.kind);
    if (dataUrl) await applySuggestion({ field, value: { type: 'image', dataUrl } });
    return;
  }
  // Nothing saved for this field: drop an empty text box in edit mode.
  await applySuggestion({ field, value: { type: 'text', text: '' } });
}

async function applySuggestion(s: AutofillSuggestion): Promise<void> {
  const size = s.value?.type === 'image' ? await imageSize(s.value.dataUrl) : undefined;
  const placement = suggestionToPlacement(s, size);
  if (placement) current?.editor.addPlacement(placement);
}

// ---------------------------------------------------------------- signatures

async function getSignature(kind: ImageFieldKind): Promise<string | null> {
  const saved =
    profile()?.signatures.find((s) => s.kind === kind)?.dataUrl ?? guestSignatures[kind];
  if (saved) return saved;
  const dataUrl = await openSignaturePad(kind, profile()?.values.fullName);
  if (!dataUrl) return null;
  if (session) {
    const p = session.profile;
    await session.save({
      ...p,
      signatures: [...p.signatures, { id: crypto.randomUUID(), kind, dataUrl }],
    });
    toast(`${kind === 'signature' ? 'Signature' : 'Initials'} saved to your profile.`);
  } else {
    guestSignatures[kind] = dataUrl;
  }
  return dataUrl;
}

async function imageSize(dataUrl: string): Promise<{ width: number; height: number }> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  return { width: img.naturalWidth, height: img.naturalHeight };
}

/** Size an image placement to a target height, keeping its aspect ratio. */
async function imageBox(
  dataUrl: string,
  height: number,
): Promise<{ width: number; height: number }> {
  const size = await imageSize(dataUrl);
  return { width: (size.width / size.height) * height, height };
}

function today(): string {
  return formatDate(new Date(), profile()?.dateFormat ?? 'YYYY-MM-DD');
}

// ---------------------------------------------------------------- global wiring

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (file && (!current?.editor.getPlacements().length || confirmDiscard())) openFile(file);
});
window.addEventListener('beforeunload', (e) => {
  if (current?.editor.getPlacements().length) e.preventDefault();
});

showAuth();
