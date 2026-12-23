import type { ImageFieldKind } from '../types';
import { errorLine, h, openModal } from './dom';
import './profile.css';

/** Local-only cursive stacks; whichever font the OS has wins. */
const FONTS = [
  '"Brush Script MT", "Segoe Script", cursive',
  '"Snell Roundhand", "Apple Chancery", "Lucida Handwriting", cursive',
  '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive',
  '"Zapfino", "Edwardian Script ITC", "Monotype Corsiva", cursive',
];
const INKS = { Black: '#111111', Blue: '#1a3fb0' };

/** Bounding box of pixels with visible alpha, or null if there are none. */
export function inkBounds(data: Uint8ClampedArray, width: number, height: number) {
  let x0 = width,
    y0 = height,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** Makes near-white pixels transparent in place, fading the anti-aliased edge. */
export function whiteToAlpha(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const light = Math.min(data[i], data[i + 1], data[i + 2]);
    if (light > 230) data[i + 3] = 0;
    else if (light > 180) data[i + 3] = Math.round((data[i + 3] * (230 - light)) / 50);
  }
}

/** Crops a canvas to its ink plus padding. Null when blank. */
function trim(src: HTMLCanvasElement, pad = 8): HTMLCanvasElement | null {
  const ctx = src.getContext('2d')!;
  const box = inkBounds(ctx.getImageData(0, 0, src.width, src.height).data, src.width, src.height);
  if (!box) return null;
  const out = h('canvas', { width: box.width + pad * 2, height: box.height + pad * 2 });
  out
    .getContext('2d')!
    .drawImage(src, box.x, box.y, box.width, box.height, pad, pad, box.width, box.height);
  return out;
}

function renderText(text: string, font: string, ink: string): HTMLCanvasElement | null {
  const size = 96;
  const canvas = h('canvas');
  const ctx = canvas.getContext('2d')!;
  ctx.font = `${size}px ${font}`;
  canvas.width = Math.ceil(ctx.measureText(text).width + size);
  canvas.height = size * 2;
  ctx.font = `${size}px ${font}`; // resizing resets context state
  ctx.fillStyle = ink;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, size / 2, size);
  return trim(canvas);
}

async function imageToInk(file: File): Promise<HTMLCanvasElement | null> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = h('canvas', {
    width: Math.round(bitmap.width * scale),
    height: Math.round(bitmap.height * scale),
  });
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  whiteToAlpha(img.data);
  ctx.putImageData(img, 0, 0);
  return trim(canvas);
}

/** Freehand pad: quadratic curves through stroke midpoints, width varies with pressure/speed. */
function drawPad(canvas: HTMLCanvasElement, baseWidth: number, ink: () => string) {
  const ctx = canvas.getContext('2d')!;
  // At least 2x so signatures stay crisp when placed on a PDF.
  const scale = Math.max(2, devicePixelRatio || 1);
  let empty = true;
  let drawing = false;
  let last = { x: 0, y: 0, t: 0 };
  let lastMid = last;
  let lastWidth = baseWidth;

  const reset = () => {
    canvas.width = canvas.clientWidth * scale;
    canvas.height = canvas.clientHeight * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.lineCap = ctx.lineJoin = 'round';
    empty = true;
  };
  const at = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, t: e.timeStamp };
  };
  const widthFor = (e: PointerEvent, p: typeof last) => {
    let w: number;
    if (e.pointerType === 'pen' && e.pressure > 0) w = baseWidth * (0.5 + e.pressure);
    else {
      const speed = Math.hypot(p.x - last.x, p.y - last.y) / Math.max(1, p.t - last.t);
      w = baseWidth * Math.min(1.4, Math.max(0.6, 1.4 - speed * 0.4));
    }
    return lastWidth * 0.7 + w * 0.3; // smooth so width changes don't look jumpy
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    drawing = true;
    empty = false;
    last = lastMid = at(e);
    lastWidth = baseWidth;
    ctx.fillStyle = ink();
    ctx.beginPath();
    ctx.arc(last.x, last.y, baseWidth / 2, 0, Math.PI * 2);
    ctx.fill(); // a tap leaves a dot
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    for (const ev of e.getCoalescedEvents?.() ?? [e]) {
      const p = at(ev);
      const mid = { x: (last.x + p.x) / 2, y: (last.y + p.y) / 2, t: p.t };
      const w = widthFor(ev, p);
      ctx.strokeStyle = ink();
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(lastMid.x, lastMid.y);
      ctx.quadraticCurveTo(last.x, last.y, mid.x, mid.y);
      ctx.stroke();
      last = p;
      lastMid = mid;
      lastWidth = w;
    }
  });
  const end = () => {
    if (!drawing) return;
    drawing = false;
    ctx.beginPath();
    ctx.moveTo(lastMid.x, lastMid.y);
    ctx.lineTo(last.x, last.y);
    ctx.stroke();
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  return { reset, isEmpty: () => empty };
}

/** Resolves a trimmed transparent PNG data URL, or null if cancelled. */
export function openSignaturePad(kind: ImageFieldKind, typedDefault = ''): Promise<string | null> {
  const initials = kind === 'initials';
  let ink = INKS.Black;
  let uploaded: HTMLCanvasElement | null = null;

  // Draw
  const canvas = h('canvas', {
    className: `pf-pad${initials ? ' pf-pad-small' : ''}`,
    ariaLabel: `Draw your ${kind} here`,
  });
  const pad = drawPad(canvas, initials ? 2.5 : 3, () => ink);
  const drawPanel = h(
    'div',
    null,
    canvas,
    h(
      'div',
      { className: 'pf-row' },
      h('span', { className: 'muted' }, 'Draw with mouse, finger or pen'),
      h('button', { type: 'button', className: 'btn', onclick: () => pad.reset() }, 'Clear'),
    ),
  );

  // Type
  const text = h('input', {
    className: 'input',
    value: typedDefault,
    ariaLabel: initials ? 'Your initials' : 'Your name',
    placeholder: initials ? 'Initials' : 'Your name',
  });
  const previews = FONTS.map((font, i) => {
    const sample = h('span', { className: 'pf-font-sample' });
    sample.style.fontFamily = font;
    const label = h(
      'label',
      { className: 'pf-font' },
      h('input', { type: 'radio', name: 'pf-font', value: font, checked: i === 0 }),
      sample,
    );
    return { label, sample };
  });
  const syncPreviews = () => {
    for (const p of previews) {
      p.sample.textContent = text.value || (initials ? 'AB' : 'Your name');
      p.sample.style.color = ink;
    }
  };
  text.addEventListener('input', syncPreviews);
  const typePanel = h(
    'div',
    null,
    text,
    h(
      'div',
      { className: 'pf-fonts', role: 'radiogroup', ariaLabel: 'Style' },
      ...previews.map((p) => p.label),
    ),
  );

  // Upload
  const uploadPreview = h('img', { className: 'pf-upload-preview', alt: '' });
  uploadPreview.hidden = true;
  const file = h('input', { type: 'file', accept: 'image/*', className: 'input' });
  const uploadPanel = h(
    'div',
    null,
    h(
      'label',
      { className: 'pf-field' },
      h('span', null, 'Photo or scan of your ' + kind + ' on white paper'),
      file,
    ),
    uploadPreview,
  );

  // Ink (draw + type)
  const inkRow = h(
    'div',
    { className: 'pf-row pf-ink', role: 'radiogroup', ariaLabel: 'Ink colour' },
    ...Object.entries(INKS).map(([name, color], i) =>
      h(
        'label',
        null,
        h('input', {
          type: 'radio',
          name: 'pf-ink',
          checked: i === 0,
          onchange: () => {
            ink = color;
            syncPreviews();
          },
        }),
        h('span', { className: 'pf-swatch', title: name }),
        name,
      ),
    ),
  );
  inkRow
    .querySelectorAll<HTMLElement>('.pf-swatch')
    .forEach((s, i) => (s.style.background = Object.values(INKS)[i]));

  // Tabs
  const panels = { Draw: drawPanel, Type: typePanel, Upload: uploadPanel };
  let active: keyof typeof panels = 'Draw';
  const tabs = Object.keys(panels).map((name) =>
    h(
      'button',
      {
        type: 'button',
        className: 'pf-tab',
        role: 'tab',
        onclick: () => show(name as keyof typeof panels),
      },
      name,
    ),
  );
  const show = (name: keyof typeof panels) => {
    active = name;
    tabs.forEach((t) => (t.ariaSelected = String(t.textContent === name)));
    for (const [key, panel] of Object.entries(panels)) panel.hidden = key !== name;
    inkRow.hidden = name === 'Upload';
    error.textContent = '';
    if (name === 'Type') text.focus();
  };

  const error = errorLine();
  const cancel = h('button', { type: 'button', className: 'btn' }, 'Cancel');
  const use = h('button', { type: 'submit', className: 'btn btn-primary' }, 'Use ' + kind);
  const form = h(
    'form',
    null,
    h('h2', null, initials ? 'Add initials' : 'Add signature'),
    h('div', { className: 'pf-tabs', role: 'tablist' }, ...tabs),
    inkRow,
    drawPanel,
    typePanel,
    uploadPanel,
    error,
    h('div', { className: 'modal-actions' }, cancel, use),
  );
  const dialog = openModal(form);
  show('Draw');
  syncPreviews();
  pad.reset(); // needs layout, so after showModal

  file.addEventListener('change', async () => {
    error.textContent = '';
    const f = file.files?.[0];
    uploaded = null;
    uploadPreview.hidden = true;
    if (!f) return;
    try {
      uploaded = await imageToInk(f);
      if (!uploaded) throw new Error();
      uploadPreview.src = uploaded.toDataURL();
      uploadPreview.hidden = false;
    } catch {
      error.textContent = 'Could not read that image.';
    }
  });

  return new Promise((resolve) => {
    let result: string | null = null;
    cancel.onclick = () => dialog.close();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const font = form.querySelector<HTMLInputElement>('input[name="pf-font"]:checked')!.value;
      const out =
        active === 'Draw'
          ? pad.isEmpty()
            ? null
            : trim(canvas)
          : active === 'Type'
            ? text.value.trim() && renderText(text.value.trim(), font, ink)
            : uploaded;
      if (!out) {
        error.textContent =
          active === 'Draw'
            ? 'Draw something first.'
            : active === 'Type'
              ? 'Type something first.'
              : 'Choose an image first.';
        return;
      }
      result = out.toDataURL('image/png');
      dialog.close();
    });
    dialog.addEventListener('close', () => resolve(result));
  });
}
