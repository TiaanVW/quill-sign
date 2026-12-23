/**
 * Shared contracts between modules. All geometry is in PDF points with a
 * TOP-LEFT origin per page (y grows downward), so UI code never has to think
 * about PDF's bottom-left coordinate system. Only the PDF exporter converts.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Profile values that can be autofilled as plain text. */
export const TEXT_FIELD_KINDS = [
  'fullName',
  'firstName',
  'lastName',
  'initialsText',
  'date',
  'email',
  'phone',
  'address',
  'city',
  'postalCode',
  'country',
  'company',
  'jobTitle',
  'idNumber',
] as const;

export type TextFieldKind = (typeof TEXT_FIELD_KINDS)[number];
export type ImageFieldKind = 'signature' | 'initials';
/** `text` = a blank we found but could not classify. */
export type FieldKind = TextFieldKind | ImageFieldKind | 'text';

export interface TextItem {
  str: string;
  rect: Rect;
}

export interface PageInfo {
  index: number;
  width: number;
  height: number;
  textItems: TextItem[];
  /** Horizontal rules drawn as vector paths (signature lines are often these, not underscores). */
  lines: Rect[];
}

export interface FormFieldInfo {
  name: string;
  page: number;
  rect: Rect;
  type: 'text' | 'checkbox' | 'signature' | 'other';
}

export interface LoadedDoc {
  name: string;
  /** PDF bytes. Images are converted to a one-page PDF on load. */
  bytes: Uint8Array;
  pages: PageInfo[];
  formFields: FormFieldInfo[];
  /** Renders a page to a canvas at `scale` CSS px per PDF point (devicePixelRatio handled inside). */
  renderPage(pageIndex: number, scale: number): Promise<HTMLCanvasElement>;
  destroy(): void;
}

export interface DetectedField {
  id: string;
  kind: FieldKind;
  page: number;
  /** Where the value should be placed. */
  rect: Rect;
  /** Human readable label, e.g. "Signature" or the nearby text we matched. */
  label: string;
  /** Set when the field is a real AcroForm field we can fill natively. */
  formFieldName?: string;
  /** 0..1 */
  confidence: number;
}

export interface SavedSignature {
  id: string;
  kind: ImageFieldKind;
  /** Transparent PNG data URL. */
  dataUrl: string;
}

export interface CustomPreset {
  id: string;
  label: string;
  value: string;
}

export interface Profile {
  id: string;
  name: string;
  values: Partial<Record<TextFieldKind, string>>;
  signatures: SavedSignature[];
  customPresets: CustomPreset[];
  /** Tokens: YYYY, MM, DD, MMM (short month name). */
  dateFormat: string;
}

interface PlacementBase {
  id: string;
  page: number;
  rect: Rect;
}

export type Placement =
  | (PlacementBase & { type: 'text'; text: string; fontSize: number })
  | (PlacementBase & { type: 'image'; dataUrl: string })
  | (PlacementBase & { type: 'check' });

/** A placement before it has an id. Distributes Omit over the union so the discriminant survives. */
export type NewPlacement = Placement extends infer P
  ? P extends Placement
    ? Omit<P, 'id'>
    : never
  : never;

export type ExportFormat = 'pdf' | 'docx' | 'png' | 'jpg';
