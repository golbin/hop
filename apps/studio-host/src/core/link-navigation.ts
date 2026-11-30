import { invoke, isTauri } from '@tauri-apps/api/core';
import { navigateLink as navigateUpstream } from '../upstream/link-navigation';

export function openDesktopWebLink(uri: string): Promise<void> {
  return invoke('open_web_link', { uri });
}

export function navigateLink(...args: Parameters<typeof navigateUpstream>) {
  const [destination] = args;
  if (destination.kind === 'web' && isTauri()) {
    return openDesktopWebLink(destination.uri).then(() => true);
  }
  return navigateUpstream(...args);
}
