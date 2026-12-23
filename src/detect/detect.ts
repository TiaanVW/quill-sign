/**
 * Finds the places in a document where the user has to write something and
 * guesses what goes there. Pure: works on extracted PageInfo / FormFieldInfo
 * only, so it is unit-testable without pdf.js or a DOM.
 */
import type { DetectedField, FieldKind, FormFieldInfo, PageInfo, Rect } from '../types';

interface Rule {
  kind: FieldKind;
  /** Matched against the whole normalized label (lowercase, no punctuation). */
  patterns: RegExp[];
  /** Ambiguous words: only match a short standalone label, never the tail of a sentence. */
  strict?: boolean;
}

const PERSON =
  '(?:signatory|employee|applicant|client|customer|member|tenant|lessee|lessor|landlord|purchaser|seller|buyer|patient|parent|guardian|student|witness|director|ondertekenaar|werknemer|aansoeker|kliënt|lid|huurder|verhuurder|koper|verkoper|pasiënt|ouer|voog|getuie|direkteur)';

/**
 * Keyword table, first match wins. Order matters: more specific phrases
 * ("name of company", "date of birth") must come before generic ones.
 */
export const LABEL_RULES: Rule[] = [
  // Blanks that look like a known kind but must NOT be autofilled.
  {
    kind: 'text',
    patterns: [
      /^(?:date|place) of birth$/,
      /^birth ?date$/,
      /^dob$/,
      /^geboorte ?datum$/,
      /^(?:geboorte|geboorteplek)$/,
      /^(?:issue|expiry|expiration) date$/,
      /^date of (?:issue|expiry|appointment|commencement)$/,
    ],
  },
  { kind: 'city', patterns: [/^(?:thus )?(?:done and )?signed at$/, /^geteken te$/] },
  {
    kind: 'date',
    patterns: [
      /^(?:signed on|date signed|signature date|signed date|today s date|current date|geteken op)$/,
      /^(?:date|datum)$/,
    ],
  },
  {
    kind: 'company',
    patterns: [
      /^(?:company|employer|organi[sz]ation|business|firm|entity|maatskappy|werkgewer|organisasie|besigheid|onderneming)(?: name| naam)?$/,
      /^(?:name|naam) (?:of|van) (?:the |die )?(?:company|employer|organi[sz]ation|business|entity|firm|maatskappy|werkgewer|besigheid)$/,
      /^(?:registered|trading) name$/,
    ],
  },
  {
    kind: 'signature',
    patterns: [
      /^(?:[a-z]+ ){0,2}signature$/,
      /^signature (?:of|by) (?:the )?(?!the\b)[a-z]+(?: [a-z]+)?$/,
      /^(?:[a-zë]+ ){0,2}handtekening$/,
      /^handtekening (?:van|deur) (?:die )?(?!die\b)[a-zë]+(?: [a-zë]+)?$/,
      /^(?:sign here|signed|signed by|signed for and on behalf of)$/,
      /^(?:geteken|teken hier|geteken deur)$/,
    ],
  },
  { kind: 'initials', patterns: [/^(?:initials?|initial here|paraaf|parafeer)$/] },
  {
    kind: 'firstName',
    patterns: [/^(?:first|given|christian|fore) ?names?$/, /^fname$/, /^voorname?$/],
  },
  {
    kind: 'lastName',
    patterns: [/^(?:(?:[a-z]+ )?surname|last ?name|family name|lname|maiden name)$/],
  },
  { kind: 'lastName', patterns: [/^van$/], strict: true },
  { kind: 'initialsText', patterns: [/^voorletters$/] },
  {
    kind: 'fullName',
    patterns: [
      /^(?:(?:full|print|printed|your|customer|client|applicant|employee|patient|member|tenant|student|contact) )?names?(?: in full)?$/,
      /^(?:name|first names?|initials) (?:and|&) surname$/,
      /^surname (?:and|&) (?:initials|first names?|full names?)$/,
      new RegExp(`^name (?:of|by) (?:the )?${PERSON}$`),
      new RegExp(`^naam (?:van|deur) (?:die )?${PERSON}$`),
      /^(?:volle )?name?$/,
      /^naam(?: en van)?$/,
      /^(?:van en voorletters|voorletters en van|volle naam)$/,
    ],
  },
  { kind: 'email', patterns: [/^e ?mail(?: address)?$/, /^e ?pos(?: ?adres)?$/] },
  {
    kind: 'phone',
    patterns: [
      /^(?:(?:home|work|office|business|daytime|alternative|contact) )?(?:tel(?:ephone)?|phone|cell(?: ?phone)?|mobile|landline)(?: (?:no|number|nr))?$/,
      /^contact (?:no|number|nr)$/,
      /^(?:selfoon|telefoon|kontak|sel)(?: ?(?:nommer|nr|no))?$/,
    ],
  },
  {
    kind: 'address',
    patterns: [
      /^(?:(?:physical|postal|residential|home|street|business|work|delivery|billing|domicilium) )?address$/,
      /^domicilium(?: citandi et executandi)?$/,
      /^(?:woon|pos|straat|fisiese |besigheids)? ?adres$/,
    ],
  },
  {
    kind: 'postalCode',
    patterns: [/^(?:postal|post|zip|area) ?code$/, /^(?:zip|postcode|poskode)$/],
  },
  { kind: 'city', patterns: [/^(?:city|town|suburb|stad|dorp|voorstad)$/] },
  { kind: 'city', patterns: [/^(?:place|plek)$/], strict: true },
  { kind: 'country', patterns: [/^country(?: of residence)?$/] },
  { kind: 'country', patterns: [/^land$/], strict: true },
  {
    kind: 'jobTitle',
    patterns: [
      /^(?:job title|position|designation|occupation|capacity|job role|posisie|beroep|hoedanigheid)$/,
    ],
  },
  { kind: 'jobTitle', patterns: [/^amp$/], strict: true },
  {
    kind: 'idNumber',
    patterns: [
      /^(?:sa )?(?:id|identity|identification)(?: (?:document|card))? ?(?:number|no|nr)$/,
      /^(?:id|passport)(?: (?:or )?passport)?(?: (?:number|no|nr))?$/,
      /^(?:id|identiteits) ?(?:nommer|nr|no)$/,
    ],
  },
];

const WITNESS = /\b(?:witness|getuie)\b/;

/** Lowercase, strip numbering, punctuation, "(s)", required-asterisks and trailing colon. */
export function normalizeLabel(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(s\)/g, 's')
    .replace(/^\s*(?:\(?[0-9]{1,2}(?:\.[0-9]+)*[.)]|\(?[a-h][.)])\s+/, '')
    .replace(/[^a-zëêéèôûï/&\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchWhole(label: string, allowStrict: boolean): FieldKind | undefined {
  for (const rule of LABEL_RULES) {
    if (rule.strict && !allowStrict) continue;
    if (rule.patterns.some((p) => p.test(label))) return rule.kind;
  }
  return undefined;
}

/**
 * Classify a label. Tries the whole label, then each "/"-separated part
 * ("City/Town", "ID/Passport no"). With `tail`, also tries the last 1–4 words,
 * for blanks inside sentences ("... signed at ______").
 */
export function classifyLabel(
  raw: string,
  tail = false,
): { kind: FieldKind; whole: boolean } | undefined {
  const label = normalizeLabel(raw);
  if (!label) return undefined;
  const words = label.split(' ');
  if (words.length <= 6) {
    for (const part of [label, ...label.split('/')]) {
      const k = matchWhole(part.trim(), true);
      if (k) return { kind: k, whole: true };
    }
  }
  if (!tail) return undefined;
  const flat = label.replace(/\//g, ' ').split(' ').filter(Boolean);
  for (let n = Math.min(4, flat.length - 1); n >= 1; n--) {
    const kind = matchWhole(flat.slice(-n).join(' '), false);
    if (kind) return { kind, whole: false };
  }
  return undefined;
}

/** A piece of a text item: either words or a blank (underscore / dot-leader run). */
interface Seg {
  str: string;
  rect: Rect;
  blank: boolean;
  used?: boolean;
}

/** A horizontal line a value can be written on. `y` is the line itself. */
interface WriteLine {
  x: number;
  y: number;
  width: number;
  seg?: Seg;
  lineIdx?: number;
}

const BLANK_RE = /_{3,}|\.{5,}|…{2,}/g;
const right = (r: Rect) => r.x + r.width;
const bottom = (r: Rect) => r.y + r.height;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Split items into text/blank segments, sub-rects by character proportion. */
function segment(page: PageInfo): Seg[] {
  const out: Seg[] = [];
  for (const item of page.textItems) {
    const { str, rect } = item;
    if (!str.trim()) continue;
    const per = rect.width / Math.max(1, str.length);
    const sub = (a: number, b: number) => ({ ...rect, x: rect.x + a * per, width: (b - a) * per });
    let last = 0;
    for (const m of str.matchAll(BLANK_RE)) {
      const start = m.index;
      if (str.slice(last, start).trim())
        out.push({ str: str.slice(last, start).trim(), rect: sub(last, start), blank: false });
      out.push({ str: m[0], rect: sub(start, start + m[0].length), blank: true });
      last = start + m[0].length;
    }
    if (str.slice(last).trim())
      out.push({ str: str.slice(last).trim(), rect: sub(last, str.length), blank: false });
  }
  return out;
}

/** Group segments into baseline rows, sorted left→right, merging adjacent words into phrases. */
function rows(segs: Seg[]): Seg[][] {
  const sorted = [...segs].sort((a, b) => bottom(a.rect) - bottom(b.rect) || a.rect.x - b.rect.x);
  const result: Seg[][] = [];
  for (const s of sorted) {
    const row = result[result.length - 1];
    if (row && Math.abs(bottom(row[0].rect) - bottom(s.rect)) < 0.4 * Math.max(4, s.rect.height))
      row.push(s);
    else result.push([s]);
  }
  return result.map((row) => {
    row.sort((a, b) => a.rect.x - b.rect.x);
    const merged: Seg[] = [];
    for (const s of row) {
      const prev = merged[merged.length - 1];
      const h = Math.max(s.rect.height, prev?.rect.height ?? 0);
      if (
        prev &&
        !prev.blank &&
        !s.blank &&
        !prev.str.endsWith(':') &&
        s.rect.x - right(prev.rect) < 0.8 * h
      ) {
        const x = Math.min(prev.rect.x, s.rect.x);
        const y = Math.min(prev.rect.y, s.rect.y);
        prev.rect = {
          x,
          y,
          width: right(s.rect) - x,
          height: Math.max(bottom(prev.rect), bottom(s.rect)) - y,
        };
        prev.str = `${prev.str} ${s.str}`;
      } else merged.push({ ...s });
    }
    return merged;
  });
}

function fieldHeight(kind: FieldKind, textH: number): number {
  if (kind === 'signature') return clamp(textH * 3, 24, 54);
  if (kind === 'initials') return clamp(textH * 2, 16, 36);
  return clamp(textH * 1.15, 9, 24);
}

/** A rect sitting on a writing line at `lineY`. */
function onLine(kind: FieldKind, x: number, lineY: number, width: number, textH: number): Rect {
  const height = fieldHeight(kind, textH);
  return { x, y: lineY - height, width, height };
}

const overlapX = (a: { x: number; width: number }, b: { x: number; width: number }) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));

type Candidate = Omit<DetectedField, 'id'>;

function detectPage(page: PageInfo): Candidate[] {
  const out: Candidate[] = [];
  const grid = rows(segment(page));
  const lineUsed = page.lines.map(() => false);
  const margin = Math.min(36, page.width * 0.05);

  // Writing lines usable for "label under/over a line": vector rules plus underscore runs.
  const writeLines = (): WriteLine[] => [
    ...page.lines
      .map((l, lineIdx) => ({ x: l.x, y: l.y + l.height / 2, width: l.width, lineIdx }))
      .filter((r) => !lineUsed[r.lineIdx] && r.width <= page.width * 0.6),
    ...grid
      .flat()
      .filter((s) => s.blank && !s.used)
      .map((seg) => ({ x: seg.rect.x, y: bottom(seg.rect), width: seg.rect.width, seg })),
  ];
  const claim = (r: WriteLine) => {
    if (r.seg) r.seg.used = true;
    if (r.lineIdx !== undefined) lineUsed[r.lineIdx] = true;
  };

  const push = (kind: FieldKind, rect: Rect, label: string, confidence: number) => {
    if (WITNESS.test(label.toLowerCase())) confidence *= 0.5;
    out.push({ kind, page: page.index, rect, label: label.replace(/[:\s_.…]+$/, ''), confidence });
  };

  for (const row of grid) {
    row.forEach((p, i) => {
      if (p.blank) return;
      const h = clamp(p.rect.height || 10, 6, 24);
      const next = row[i + 1];

      // (a) label directly followed by an underscore blank.
      if (next?.blank && !next.used) {
        const c = classifyLabel(p.str, true);
        if (!c) return;
        next.used = true;
        push(
          c.kind,
          onLine(c.kind, next.rect.x, bottom(next.rect), next.rect.width, h),
          p.str,
          c.whole ? 0.9 : 0.7,
        );
        return;
      }

      // Otherwise only short, standalone labels count, so prose is ignored.
      const c = classifyLabel(p.str);
      if (!c) return;
      const kind = c.kind;
      const limit = next ? next.rect.x - 4 : page.width - margin;
      const base = bottom(p.rect);

      // (b) a vector line on the same baseline, to the right of (or running under) the label.
      const li = page.lines.findIndex(
        (l, k) =>
          !lineUsed[k] &&
          Math.abs(l.y - base) < 0.7 * h &&
          right(l) > right(p.rect) + 20 &&
          l.x >= p.rect.x - 2 &&
          l.x < limit,
      );
      if (li >= 0) {
        const l = page.lines[li];
        lineUsed[li] = true;
        const x = Math.max(l.x, right(p.rect) + 2);
        push(kind, onLine(kind, x, l.y, Math.min(right(l), limit) - x, h), p.str, 0.85);
        return;
      }

      // (c) "Label:" followed by empty space.
      const space = limit - (right(p.rect) + 4);
      if (p.str.trim().endsWith(':') && space >= 40) {
        push(kind, onLine(kind, right(p.rect) + 4, base, space, h), p.str, 0.65);
        return;
      }

      // (b) a line directly above the label (signature line with caption under it), else below.
      const cands = writeLines().filter(
        (r) => overlapX(r, p.rect) >= 0.5 * Math.min(p.rect.width, r.width),
      );
      const above = cands
        .filter((r) => r.y <= p.rect.y + 0.3 * h && r.y >= p.rect.y - 2 * h)
        .sort((a, b) => b.y - a.y)[0];
      const below = cands
        .filter((r) => r.y >= base + 0.3 * h && r.y <= base + 2.5 * h)
        .sort((a, b) => a.y - b.y)[0];
      const r = above ?? below;
      if (r) {
        claim(r);
        push(kind, onLine(kind, r.x, r.y, r.width, h), p.str, 0.8);
      }
    });
  }

  // Unlabelled underscore blanks: maybe captioned right after, "______ (full name)".
  for (const row of grid) {
    row.forEach((s, i) => {
      if (!s.blank || s.used) return;
      const h = clamp(s.rect.height || 10, 6, 24);
      const after = row[i + 1];
      const c =
        after && !after.blank && /^\(.*\)$/.test(after.str.trim())
          ? classifyLabel(after.str)
          : undefined;
      const kind = c?.kind ?? 'text';
      push(
        kind,
        onLine(kind, s.rect.x, bottom(s.rect), s.rect.width, h),
        c ? after.str.replace(/[()]/g, '') : 'Blank',
        c ? 0.6 : 0.3,
      );
    });
  }

  // Unlabelled vector lines with nothing written on (or hugging) them: likely blanks, not table borders.
  const words = grid.flat().filter((s) => !s.blank);
  page.lines.forEach((l, k) => {
    if (lineUsed[k] || l.width < 50 || l.width > page.width * 0.6) return;
    const crowded = words.some(
      (w) => overlapX(w.rect, l) > 0 && bottom(w.rect) > l.y - 14 && w.rect.y < l.y + 8,
    );
    if (!crowded) push('text', onLine('text', l.x, l.y, l.width, 10), 'Blank', 0.2);
  });

  // Footer "Initials" is a handwritten paraaf; elsewhere (personal details) it's printed text.
  for (const f of out) {
    if (f.kind === 'initials' && f.rect.y < page.height * 0.8 && /initial/i.test(f.label))
      f.kind = 'initialsText';
  }
  return out;
}

/** Classify an AcroForm field by its name ("applicant_first_name[0]" -> firstName). */
function fromFormField(f: FormFieldInfo): Candidate | undefined {
  if (f.type === 'checkbox' || f.type === 'other') return undefined;
  const words = f.name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\-.[\]0-9]+/g, ' ')
    .trim();
  let kind: FieldKind =
    f.type === 'signature' || /\b(?:sig|signature|handtekening)\b/i.test(words)
      ? 'signature'
      : (classifyLabel(words, true)?.kind ?? 'text');
  if (f.type === 'text' && kind === 'initials') kind = 'initialsText';
  return {
    kind,
    page: f.page,
    rect: f.rect,
    label: f.name,
    formFieldName: f.name,
    confidence: kind === 'text' ? 0.5 : 0.95,
  };
}

function overlapRatio(a: Rect, b: Rect): number {
  const w = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.width * a.height, b.width * b.height);
}

export function detectFields(input: {
  pages: PageInfo[];
  formFields: FormFieldInfo[];
}): DetectedField[] {
  const all: Candidate[] = [
    ...input.formFields.map(fromFormField).filter((c): c is Candidate => !!c),
    ...input.pages.flatMap(detectPage),
  ].filter((c) => c.rect.width > 4 && c.rect.height > 4);

  // Dedupe: AcroForm first, then by confidence.
  const acro = (c: Candidate) => Number(c.formFieldName !== undefined);
  all.sort((a, b) => acro(b) - acro(a) || b.confidence - a.confidence);
  const kept: Candidate[] = [];
  for (const c of all) {
    if (!kept.some((k) => k.page === c.page && overlapRatio(k.rect, c.rect) > 0.5)) kept.push(c);
  }

  // Reading order: page, then line (by bottom edge, with tolerance), then x.
  kept.sort(
    (a, b) =>
      a.page - b.page ||
      (Math.abs(bottom(a.rect) - bottom(b.rect)) > 4
        ? bottom(a.rect) - bottom(b.rect)
        : a.rect.x - b.rect.x),
  );
  const perPage = new Map<number, number>();
  return kept.map((c) => {
    const n = perPage.get(c.page) ?? 0;
    perPage.set(c.page, n + 1);
    return { id: `${c.page}-${n}`, ...c };
  });
}
