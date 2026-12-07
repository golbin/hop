import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '@/upstream/i18n';
import { localizeContextMenuItems } from './context-menu';

const items = [
  { type: 'command' as const, commandId: 'edit:cut' },
  { type: 'command' as const, commandId: 'table:border-each', label: '셀 테두리/배경 - 각 셀마다 적용(E)...' },
  { type: 'command' as const, commandId: 'format:char-shape', label: '글자 모양' },
  { type: 'command' as const, commandId: 'insert:comment', label: 'Insert memo' },
];

describe('localizeContextMenuItems', () => {
  afterEach(() => setLocale('ko'));

  it('keeps upstream labels in Korean', () => {
    setLocale('ko');
    expect(localizeContextMenuItems(items)).toBe(items);
  });

  it('replaces hardcoded Korean labels in English and keeps the rest', () => {
    setLocale('en');
    expect(localizeContextMenuItems(items).map((item) => item.label)).toEqual([
      undefined,
      'Cell Borders/Shading - Apply to Each Cell(E)...',
      undefined, // ContextMenu falls back to the translated command label.
      'Insert memo',
    ]);
  });
});
