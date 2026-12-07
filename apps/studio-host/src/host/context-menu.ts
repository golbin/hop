import { getLocale, t } from '../hop-i18n';
import { ContextMenu } from '@/upstream/ui';

type ContextMenuItems = Parameters<ContextMenu['show']>[2];

const HANGUL = /[가-힣]/;

// 커맨드 라벨만으로는 뜻이 부족한 항목. 나머지는 이미 번역된 커맨드 라벨을 쓴다.
const LABEL_KEYS: Record<string, string> = {
  '셀 테두리/배경 - 각 셀마다 적용(E)...': 'hop.contextMenu.borderEach',
  '셀 테두리/배경 - 하나의 셀처럼 적용(Z)...': 'hop.contextMenu.borderOne',
  '수식으로 변환하여 편집...': 'hop.contextMenu.equationConvertEdit',
};

/** upstream 이 우클릭 메뉴에 직접 쓴 한국어 문구를 바꾼다. edwardkim/rhwp#10013 이 들어오면 지운다. */
export function localizeContextMenuItems(items: ContextMenuItems): ContextMenuItems {
  if (getLocale() === 'ko') return items;
  return items.map((item) => {
    if (!item.label || !HANGUL.test(item.label)) return item;
    const key = LABEL_KEYS[item.label];
    return { ...item, label: key ? t(key) : undefined };
  });
}

export class HopContextMenu extends ContextMenu {
  override show(x: number, y: number, items: ContextMenuItems): void {
    super.show(x, y, localizeContextMenuItems(items));
  }
}
