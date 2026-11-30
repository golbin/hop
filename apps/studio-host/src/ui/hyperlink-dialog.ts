import { isTauri } from '@tauri-apps/api/core';
import { HyperlinkDialog as UpstreamHyperlinkDialog } from '../upstream/ui';
import { openDesktopWebLink } from '../core/link-navigation';

export { confirmHyperlinkEdit } from '../upstream/ui';
export type { HyperlinkEdit } from '../upstream/ui';

export class HyperlinkDialog extends UpstreamHyperlinkDialog {
  protected override createBody(): HTMLElement {
    const body = super.createBody();
    if (!isTauri()) return body;
    const preview = body.querySelector<HTMLButtonElement>('#hyperlink-preview')!;
    const address = body.querySelector<HTMLInputElement>('#hyperlink-uri')!;
    const error = body.querySelector<HTMLElement>('#hyperlink-error')!;
    preview.addEventListener('click', (event) => {
      event.stopImmediatePropagation();
      error.textContent = '';
      void openDesktopWebLink(address.value.trim()).catch((reason) => {
        error.textContent = String(reason);
      });
    }, { capture: true });
    return body;
  }
}
