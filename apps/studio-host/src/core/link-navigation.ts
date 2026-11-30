import { invoke, isTauri } from '@tauri-apps/api/core';
import { navigateLink as navigateUpstream } from '../upstream/link-navigation';

export function navigateLink(...args: Parameters<typeof navigateUpstream>) {
  const [destination] = args;
  if (destination.kind === 'web' && isTauri()) {
    return invoke<void>('open_web_link', { uri: destination.uri }).then(() => true);
  }
  return navigateUpstream(...args);
}
