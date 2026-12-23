type Child = Node | string | null | false | undefined;

/** Tiny element builder: `h('button', { className: 'btn', onclick }, 'Save')`. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Opens a native modal dialog; it removes itself from the DOM when closed. */
export function openModal(...children: Child[]): HTMLDialogElement {
  const dialog = h('dialog', { className: 'modal' }, ...children);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

/** Inline error line; set `.textContent` to show, '' to hide. */
export const errorLine = () => h('p', { className: 'pf-error', role: 'alert' });
