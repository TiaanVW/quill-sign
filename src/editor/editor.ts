import './editor.css';
import { FIELD_LABELS } from '../fields';
import { CHECK_POINTS } from '../export/geometry';
import type { DetectedField, LoadedDoc, NewPlacement, PageInfo, Placement, Rect } from '../types';

export type PlacementTemplate =
  | { type: 'text'; text: string; fontSize: number; width: number; height: number }
  | { type: 'image'; dataUrl: string; width: number; height: number }
  | { type: 'check'; width: number; height: number };

export interface Editor {
  addPlacement(p: NewPlacement): Placement;
  updatePlacement(id: string, patch: Partial<Placement>): void;
  removePlacement(id: string): void;
  getPlacements(): Placement[];
  /** Next click on a page drops this template centered at the click point (ghost preview follows the cursor). Esc cancels. Pass null to cancel. */
  setPendingPlacement(t: PlacementTemplate | null): void;
  setDetectedFields(fields: DetectedField[]): void;
  setZoom(scale: number): void;
  getZoom(): number;
  fitWidth(): void;
  undo(): void;
  redo(): void;
  destroy(): void;
}

export interface EditorOptions {
  onChange?(placements: Placement[]): void;
  /** User clicked an unfilled detected field highlight. */
  onFieldClick?(field: DetectedField): void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const MAX_FIT_ZOOM = 1.5;
const MIN_SIZE = 6; // pt
const MAX_HISTORY = 100;
const DRAG_THRESHOLD = 3; // px

interface PageView {
  info: PageInfo;
  el: HTMLDivElement;
  overlay: HTMLDivElement;
  canvas?: HTMLCanvasElement;
  /** Scale of the last requested render; avoids duplicate renders. */
  requested: number;
  visible: boolean;
}

/** A length in points, scaled by the editor's `--s` CSS variable (so zoom is one style change). */
const pt = (n: number) => `calc(var(--s) * ${n}px)`;
const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);
const clone = <T>(v: T): T => structuredClone(v);
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const e = document.createElement(tag);
  e.className = className;
  if (text) e.textContent = text;
  return e;
}

export function createEditor(
  container: HTMLElement,
  doc: LoadedDoc,
  opts: EditorOptions = {},
): Editor {
  let placements: Placement[] = [];
  let fields: DetectedField[] = [];
  const undoStack: Placement[][] = [];
  let redoStack: Placement[][] = [];
  let selectedId: string | null = null;
  let editingId: string | null = null;
  let pending: PlacementTemplate | null = null;
  let scale = 1;
  let renderTimer = 0;
  let destroyed = false;
  const nodes = new Map<string, HTMLElement>();
  let fieldNodes: { field: DetectedField; node: HTMLElement }[] = [];

  const root = el('div', 'q-editor');
  const pagesEl = el('div', 'q-pages');
  const toolbar = el('div', 'q-toolbar');
  toolbar.setAttribute('role', 'toolbar');
  // Keep focus (and an in-progress text edit) when clicking toolbar buttons.
  toolbar.addEventListener('mousedown', (e) => e.preventDefault());
  const ghost = el('div', 'q-ghost');
  root.append(pagesEl);
  container.append(root);

  const pages: PageView[] = doc.pages.map((info) => {
    const page = el('div', 'q-page');
    page.style.width = pt(info.width);
    page.style.height = pt(info.height);
    page.setAttribute('aria-label', `Page ${info.index + 1}`);
    const overlay = el('div', 'q-overlay');
    page.append(overlay);
    pagesEl.append(page);
    return { info, el: page, overlay, requested: 0, visible: false };
  });

  // ---- state helpers -------------------------------------------------------

  const find = (id: string | null) => placements.find((p) => p.id === id);
  const emit = () => opts.onChange?.(clone(placements));

  function pushHistory(snapshot = clone(placements)) {
    undoStack.push(snapshot);
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack = [];
  }

  /** Apply a user-visible change as one undo step. */
  function mutate(fn: () => void) {
    pushHistory();
    fn();
    render();
    emit();
  }

  function clampRect(p: Placement) {
    const info = pages[p.page]?.info;
    if (!info) return;
    const r = p.rect;
    r.width = Math.max(r.width, 1);
    r.height = Math.max(r.height, 1);
    r.x = clamp(r.x, 0, Math.max(0, info.width - r.width));
    r.y = clamp(r.y, 0, Math.max(0, info.height - r.height));
  }

  function restore(from: Placement[][], to: Placement[][]) {
    const snap = from.pop();
    if (!snap) return;
    to.push(clone(placements));
    placements = snap;
    editingId = null;
    if (!find(selectedId)) selectedId = null;
    render();
    emit();
  }

  // ---- rendering -----------------------------------------------------------

  /** Visual content for a placement or a template (ghost). */
  function content(p: Placement | PlacementTemplate): HTMLElement | SVGSVGElement {
    if (p.type === 'text') return el('span', 'q-text', p.text);
    if (p.type === 'image') {
      const img = el('img');
      img.src = p.dataUrl;
      img.alt = '';
      img.draggable = false;
      return img;
    }
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 1 1');
    const line = document.createElementNS(NS, 'polyline');
    line.setAttribute('points', CHECK_POINTS.map((c) => c.join(',')).join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '0.12');
    svg.append(line);
    return svg;
  }

  function createNode(p: Placement): HTMLElement {
    const node = el('div', 'q-placement');
    node.tabIndex = 0;
    node.setAttribute('role', 'group');
    node.setAttribute('aria-roledescription', 'placed item');
    node.append(content(p), el('div', 'q-handle'));
    node.addEventListener('pointerdown', (e) => onPointerDown(e, p.id, node));
    node.addEventListener('focus', () => selectedId !== p.id && select(p.id));
    const text = node.querySelector<HTMLElement>('.q-text');
    if (text) {
      text.addEventListener('input', () => onTextInput(p.id, text, node));
      text.addEventListener('blur', () => finishEditing(p.id));
      text.addEventListener('keydown', (e) => {
        e.stopPropagation(); // keep editor shortcuts away from typing
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault();
          text.blur();
          node.focus({ preventScroll: true });
        }
      });
    }
    return node;
  }

  function place(node: HTMLElement, p: Placement) {
    const r = p.rect;
    node.style.left = pt(r.x);
    node.style.top = pt(r.y);
    node.style.height = pt(r.height);
    if (p.type === 'text') {
      node.style.fontSize = pt(p.fontSize);
      node.style.lineHeight = pt(r.height);
    } else {
      node.style.width = pt(r.width);
    }
  }

  function syncNode(node: HTMLElement, p: Placement) {
    place(node, p);
    node.classList.toggle('is-selected', p.id === selectedId);
    const pageNo = p.page + 1;
    if (p.type === 'text') {
      const text = node.querySelector<HTMLElement>('.q-text')!;
      if (editingId !== p.id && text.textContent !== p.text) text.textContent = p.text;
      node.setAttribute('aria-label', `Text "${p.text}", page ${pageNo}`);
      // Width follows content; keep the stored rect in sync for export/overlap checks.
      if (node.offsetWidth) p.rect.width = node.offsetWidth / scale;
    } else if (p.type === 'image') {
      const img = node.querySelector('img')!;
      if (img.src !== p.dataUrl) img.src = p.dataUrl;
      node.setAttribute('aria-label', `Signature image, page ${pageNo}`);
    } else {
      node.setAttribute('aria-label', `Check mark, page ${pageNo}`);
    }
  }

  function render() {
    for (const [id, node] of nodes) {
      if (!find(id)) {
        node.remove();
        nodes.delete(id);
      }
    }
    for (const p of placements) {
      const overlay = pages[p.page]?.overlay;
      if (!overlay) continue;
      let node = nodes.get(p.id);
      if (!node) nodes.set(p.id, (node = createNode(p)));
      if (node.parentElement !== overlay) overlay.append(node);
      syncNode(node, p);
    }
    renderToolbar();
    updateFieldVisibility();
  }

  function renderToolbar() {
    const p = find(selectedId);
    if (!p) return toolbar.remove();
    toolbar.replaceChildren();
    const button = (label: string, aria: string, onClick: () => void, cls = '') => {
      const b = el('button', cls, label);
      b.type = 'button';
      b.title = aria;
      b.setAttribute('aria-label', aria);
      b.addEventListener('click', onClick);
      toolbar.append(b);
    };
    if (p.type === 'text') {
      button('A−', 'Smaller text', () => setFontSize(p.id, -1));
      toolbar.append(el('span', 'q-toolbar-size', String(Math.round(p.fontSize))));
      button('A+', 'Larger text', () => setFontSize(p.id, 1));
    }
    button('Duplicate', 'Duplicate', () => duplicate(p.id));
    button('Delete', 'Delete', () => api.removePlacement(p.id), 'is-danger');
    toolbar.classList.toggle('is-below', p.rect.y * scale < 48);
    const node = nodes.get(p.id);
    if (node && toolbar.parentElement !== node) node.append(toolbar);
  }

  function overlaps(a: Rect, b: Rect) {
    const ix = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const iy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return ix > 1 && iy > 1;
  }

  function updateFieldVisibility() {
    for (const { field, node } of fieldNodes) {
      const filled = placements.some((p) => p.page === field.page && overlaps(p.rect, field.rect));
      node.classList.toggle('is-filled', filled);
    }
  }

  // ---- selection, editing, toolbar actions ---------------------------------

  function select(id: string | null) {
    if (selectedId === id) return;
    selectedId = id;
    render();
  }

  function startEditing(id: string) {
    const text = nodes.get(id)?.querySelector<HTMLElement>('.q-text');
    if (!text) return;
    editingId = id;
    pushHistory();
    text.contentEditable = 'plaintext-only';
    text.focus();
    const range = document.createRange();
    range.selectNodeContents(text);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
  }

  function onTextInput(id: string, text: HTMLElement, node: HTMLElement) {
    const p = find(id);
    if (p?.type !== 'text') return;
    if (/[\r\n]/.test(text.textContent ?? ''))
      text.textContent = text.textContent!.replace(/[\r\n]+/g, ' ');
    p.text = text.textContent ?? '';
    syncNode(node, p);
    clampRect(p); // keep a growing text box on the page
    place(node, p);
    emit();
  }

  function finishEditing(id: string) {
    if (editingId !== id) return;
    editingId = null;
    const node = nodes.get(id);
    const text = node?.querySelector<HTMLElement>('.q-text');
    if (text) text.contentEditable = 'false';
    const p = find(id);
    const before = undoStack.at(-1);
    if (p?.type === 'text' && !p.text.trim()) {
      placements = placements.filter((q) => q.id !== id);
      if (selectedId === id) selectedId = null;
    } else if (before && JSON.stringify(before) === JSON.stringify(placements)) {
      undoStack.pop(); // nothing changed: drop the snapshot taken at edit start
    }
    render();
    emit();
  }

  function setFontSize(id: string, delta: number) {
    const p = find(id);
    if (p?.type !== 'text') return;
    const size = clamp(p.fontSize + delta, 4, 96);
    if (size === p.fontSize) return;
    mutate(() => {
      p.rect.height *= size / p.fontSize;
      p.fontSize = size;
      clampRect(p);
    });
  }

  function duplicate(id: string) {
    const p = find(id);
    if (!p) return;
    const copy = api.addPlacement({
      ...clone(p),
      rect: { ...p.rect, x: p.rect.x + 12, y: p.rect.y + 12 },
    });
    select(copy.id);
    nodes.get(copy.id)?.focus({ preventScroll: true });
  }

  // ---- pointer interaction --------------------------------------------------

  function onPointerDown(e: PointerEvent, id: string, node: HTMLElement) {
    const target = e.target as HTMLElement;
    if (e.button !== 0 || pending || target.closest('.q-toolbar')) return;
    if (editingId === id && target.closest('.q-text')) return; // caret placement while typing
    const p = find(id);
    if (!p) return;
    e.preventDefault();
    e.stopPropagation();
    const wasSelected = selectedId === id;
    node.focus({ preventScroll: true });
    select(id);

    const resizing = target.classList.contains('q-handle');
    const start = { x: e.clientX, y: e.clientY, rect: { ...p.rect } };
    const startFont = p.type === 'text' ? p.fontSize : 0;
    const info = pages[p.page].info;
    const before = clone(placements);
    let moved = false;
    node.setPointerCapture?.(e.pointerId);
    toolbar.hidden = true;

    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      const r = start.rect;
      if (resizing) {
        // Uniform scale keeps image aspect ratio and text proportions.
        const k = clamp(
          Math.max((r.width + dx / scale) / r.width, (r.height + dy / scale) / r.height),
          MIN_SIZE / Math.min(r.width, r.height),
          Math.min((info.width - r.x) / r.width, (info.height - r.y) / r.height),
        );
        p.rect = { x: r.x, y: r.y, width: r.width * k, height: r.height * k };
        if (p.type === 'text') p.fontSize = startFont * k;
      } else {
        p.rect = { ...r, x: r.x + dx / scale, y: r.y + dy / scale };
      }
      clampRect(p);
      place(node, p);
    };
    const up = () => {
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerup', up);
      node.removeEventListener('pointercancel', up);
      toolbar.hidden = false;
      if (moved) {
        pushHistory(before);
        render();
        emit();
      } else if (wasSelected && p.type === 'text' && !resizing) {
        startEditing(id);
      }
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
  }

  function pagePoint(e: MouseEvent): { view: PageView; x: number; y: number } | null {
    const pageEl = (e.target as HTMLElement).closest('.q-page');
    const view = pages.find((v) => v.el === pageEl);
    if (!view) return null;
    const r = view.el.getBoundingClientRect();
    return { view, x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
  }

  pagesEl.addEventListener('pointermove', (e) => {
    const hit = pending && pagePoint(e);
    if (!hit || !pending) return ghost.remove();
    if (ghost.parentElement !== hit.view.overlay) hit.view.overlay.append(ghost);
    const { width, height } = pending;
    ghost.style.left = pt(clamp(hit.x - width / 2, 0, hit.view.info.width - width));
    ghost.style.top = pt(clamp(hit.y - height / 2, 0, hit.view.info.height - height));
  });
  pagesEl.addEventListener('pointerleave', () => ghost.remove());

  pagesEl.addEventListener('pointerdown', (e) => {
    // Clicks on placements stop propagation, so this is a click on empty page/background.
    if (!pending && !(e.target as HTMLElement).closest('.q-toolbar')) select(null);
  });

  pagesEl.addEventListener('click', (e) => {
    const t = pending;
    const hit = t && pagePoint(e);
    if (!t || !hit) return;
    api.setPendingPlacement(null);
    const base = {
      page: hit.view.info.index,
      rect: { x: hit.x - t.width / 2, y: hit.y - t.height / 2, width: t.width, height: t.height },
    };
    const p = api.addPlacement(
      t.type === 'text'
        ? { ...base, type: 'text', text: t.text, fontSize: t.fontSize }
        : t.type === 'image'
          ? { ...base, type: 'image', dataUrl: t.dataUrl }
          : { ...base, type: 'check' },
    );
    select(p.id);
    if (p.type === 'text') startEditing(p.id);
    else nodes.get(p.id)?.focus({ preventScroll: true });
  });

  // ---- keyboard -------------------------------------------------------------

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && pending) return api.setPendingPlacement(null);
    const t = e.target as HTMLElement;
    // Only act when focus is in the editor (or nowhere in particular), never in other inputs.
    if (editingId || !(root.contains(t) || t === document.body)) return;
    if (t.closest('button') && (e.key === 'Enter' || e.key === ' ')) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && (key === 'z' || key === 'y')) {
      e.preventDefault();
      if (key === 'y' || e.shiftKey) api.redo();
      else api.undo();
      return;
    }
    const p = find(selectedId);
    if (e.key === 'Escape') return select(null);
    if (!p) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      api.removePlacement(p.id);
      return;
    }
    if (mod && key === 'd') {
      e.preventDefault();
      return duplicate(p.id);
    }
    if (e.key === 'Enter' && p.type === 'text') {
      e.preventDefault();
      return startEditing(p.id);
    }
    const step = e.shiftKey ? 10 : 1;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const d = delta[e.key];
    if (d) {
      e.preventDefault();
      mutate(() => {
        p.rect.x += d[0];
        p.rect.y += d[1];
        clampRect(p);
      });
    }
  }
  document.addEventListener('keydown', onKeyDown);

  // ---- zoom & page rendering ------------------------------------------------

  function renderPage(v: PageView) {
    const target = scale;
    v.requested = target;
    doc
      .renderPage(v.info.index, target)
      .then((canvas) => {
        if (destroyed || v.requested !== target) return;
        canvas.style.width = canvas.style.height = '100%';
        if (v.canvas) v.canvas.replaceWith(canvas);
        else v.el.prepend(canvas);
        v.canvas = canvas;
      })
      .catch((err) => {
        if (v.requested === target) v.requested = 0;
        console.error(`Failed to render page ${v.info.index + 1}`, err);
      });
  }

  const renderVisible = () =>
    pages.forEach((v) => v.visible && v.requested !== scale && renderPage(v));

  // ponytail: rendered canvases are kept forever; evict far-off pages if huge docs run out of memory.
  const io =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const v = pages.find((p) => p.el === entry.target);
              if (!v) continue;
              v.visible = entry.isIntersecting;
              if (v.visible && v.requested !== scale) renderPage(v);
            }
          },
          { root, rootMargin: '100% 0px' },
        );
  pages.forEach((v) => io?.observe(v.el));

  function setZoom(next: number, anchor?: { x: number; y: number }) {
    next = clamp(next, MIN_ZOOM, MAX_ZOOM);
    if (next === scale) return;
    // Keep the point under the anchor (default: viewport centre) steady.
    const ax = anchor?.x ?? root.clientWidth / 2;
    const ay = anchor?.y ?? root.clientHeight / 2;
    const k = next / scale;
    const { scrollLeft, scrollTop } = root;
    scale = next;
    root.style.setProperty('--s', String(scale));
    root.scrollLeft = (scrollLeft + ax) * k - ax;
    root.scrollTop = (scrollTop + ay) * k - ay;
    renderToolbar();
    // Canvases stretch via CSS immediately; re-render crisp ones once zooming settles.
    clearTimeout(renderTimer);
    renderTimer = window.setTimeout(renderVisible, 150);
  }

  root.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return; // trackpad pinch arrives as ctrl+wheel
      e.preventDefault();
      const r = root.getBoundingClientRect();
      setZoom(scale * Math.exp(-e.deltaY * 0.01), { x: e.clientX - r.left, y: e.clientY - r.top });
    },
    { passive: false },
  );

  // ---- public API -----------------------------------------------------------

  const api: Editor = {
    addPlacement(input) {
      const p = { ...clone(input), id: uid() } as Placement;
      clampRect(p);
      mutate(() => placements.push(p));
      // An empty text box is useless until typed into, so open it for editing.
      if (p.type === 'text' && !p.text) startEditing(p.id);
      return clone(p);
    },
    updatePlacement(id, patch) {
      const p = find(id);
      if (!p) return;
      mutate(() => {
        Object.assign(p, clone(patch), { id });
        clampRect(p);
      });
    },
    removePlacement(id) {
      if (!find(id)) return;
      mutate(() => {
        placements = placements.filter((p) => p.id !== id);
        if (selectedId === id) selectedId = null;
        if (editingId === id) editingId = null;
      });
      if (!selectedId) root.focus({ preventScroll: true });
    },
    getPlacements: () => clone(placements),
    setPendingPlacement(t) {
      pending = t;
      root.classList.toggle('is-placing', !!t);
      ghost.remove();
      if (!t) return;
      (document.activeElement as HTMLElement | null)?.blur?.();
      ghost.replaceChildren(content(t));
      ghost.style.width = t.type === 'text' ? '' : pt(t.width);
      ghost.style.height = pt(t.height);
      ghost.style.fontSize = t.type === 'text' ? pt(t.fontSize) : '';
      ghost.style.lineHeight = pt(t.height);
    },
    setDetectedFields(next) {
      fields = next;
      fieldNodes.forEach((f) => f.node.remove());
      fieldNodes = fields.flatMap((field) => {
        const overlay = pages[field.page]?.overlay;
        if (!overlay) return [];
        const node = el('button', 'q-field');
        node.type = 'button';
        const label = FIELD_LABELS[field.kind];
        node.setAttribute('aria-label', `${label} field on page ${field.page + 1}, click to fill`);
        node.append(el('span', 'q-field-chip', label));
        Object.assign(node.style, {
          left: pt(field.rect.x),
          top: pt(field.rect.y),
          width: pt(field.rect.width),
          height: pt(field.rect.height),
        });
        node.addEventListener('click', () => opts.onFieldClick?.(field));
        overlay.prepend(node); // below placements
        return [{ field, node }];
      });
      updateFieldVisibility();
    },
    setZoom: (s) => setZoom(s),
    getZoom: () => scale,
    fitWidth() {
      const maxWidth = Math.max(...doc.pages.map((p) => p.width), 1);
      const avail = root.clientWidth - 48; // .q-pages horizontal padding
      setZoom(avail > 0 ? Math.min(MAX_FIT_ZOOM, avail / maxWidth) : 1);
    },
    undo: () => restore(undoStack, redoStack),
    redo: () => restore(redoStack, undoStack),
    destroy() {
      destroyed = true;
      clearTimeout(renderTimer);
      io?.disconnect();
      document.removeEventListener('keydown', onKeyDown);
      root.remove();
    },
  };

  root.tabIndex = -1;
  root.style.setProperty('--s', '1');
  api.fitWidth();
  if (!io) pages.forEach((v) => (v.visible = true));
  renderVisible();
  return api;
}
