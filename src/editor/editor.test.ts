import { describe, expect, it, vi } from 'vitest';
import { createEditor } from './editor';
import type { DetectedField, LoadedDoc } from '../types';

const doc: LoadedDoc = {
  name: 'a.pdf',
  bytes: new Uint8Array(),
  pages: [{ index: 0, width: 600, height: 800, textItems: [], lines: [] }],
  formFields: [],
  renderPage: async () => document.createElement('canvas'),
  destroy: () => {},
};

const setup = () => {
  const onChange = vi.fn();
  const onFieldClick = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createEditor(container, doc, { onChange, onFieldClick });
  return { editor, container, onChange, onFieldClick };
};

describe('editor', () => {
  it('adds, clamps, updates, undoes and redoes placements', () => {
    const { editor, onChange } = setup();
    const p = editor.addPlacement({
      type: 'check',
      page: 0,
      rect: { x: 590, y: -5, width: 20, height: 20 },
    });
    expect(p.rect).toMatchObject({ x: 580, y: 0 });
    editor.updatePlacement(p.id, { rect: { x: 10, y: 10, width: 20, height: 20 } });
    expect(editor.getPlacements()[0].rect.x).toBe(10);
    editor.undo();
    expect(editor.getPlacements()[0].rect.x).toBe(580);
    editor.undo();
    expect(editor.getPlacements()).toHaveLength(0);
    editor.redo();
    editor.redo();
    expect(editor.getPlacements()[0].rect.x).toBe(10);
    editor.removePlacement(p.id);
    expect(editor.getPlacements()).toHaveLength(0);
    expect(onChange).toHaveBeenLastCalledWith([]);
    editor.destroy();
  });

  it('shows field highlights until a placement covers them', () => {
    const { editor, container, onFieldClick } = setup();
    const field: DetectedField = {
      id: 'f',
      kind: 'signature',
      page: 0,
      rect: { x: 100, y: 100, width: 200, height: 30 },
      label: 'Sign',
      confidence: 1,
    };
    editor.setDetectedFields([field]);
    const node = container.querySelector<HTMLButtonElement>('.q-field')!;
    expect(node.textContent).toBe('Signature');
    node.click();
    expect(onFieldClick).toHaveBeenCalledWith(field);
    editor.addPlacement({
      type: 'check',
      page: 0,
      rect: { x: 110, y: 105, width: 20, height: 20 },
    });
    expect(node.classList.contains('is-filled')).toBe(true);
    editor.destroy();
  });

  it('drops a pending template where the page is clicked', () => {
    const { editor, container } = setup();
    editor.setPendingPlacement({ type: 'check', width: 20, height: 20 });
    const overlay = container.querySelector('.q-overlay')!;
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 50 }));
    expect(editor.getPlacements()[0].rect).toMatchObject({ x: 90, y: 40 });
    overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 50 }));
    expect(editor.getPlacements()).toHaveLength(1);
    editor.destroy();
  });
});
