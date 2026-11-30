import { describe, expect, it, vi } from 'vitest';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { navigateLink } from '../core/link-navigation';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), isTauri: vi.fn() }));

describe('document hyperlink navigation', () => {
  const context = { fileName: 'sample.hwp', sourceFormat: 'hwp' };
  const actions = { anchor: vi.fn(() => true), web: vi.fn(() => true), mail: vi.fn(), browserFallback: vi.fn() };
  const web = { kind: 'web', uri: 'https://example.org/page' } as const;

  it('opens a desktop web link through the native command', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue(undefined);
    expect(await navigateLink(web, context, actions)).toBe(true);
    expect(invoke).toHaveBeenCalledWith('open_web_link', { uri: web.uri });
    expect(actions.web).not.toHaveBeenCalled();
  });

  it('retains bookmark navigation and browser web navigation', () => {
    vi.mocked(isTauri).mockReturnValue(true);
    expect(navigateLink({ kind: 'documentAnchor', uri: '#target' }, context, actions)).toBe(true);
    expect(actions.anchor).toHaveBeenCalledWith('target');
    vi.mocked(isTauri).mockReturnValue(false);
    expect(navigateLink(web, context, actions)).toBe(true);
    expect(actions.web).toHaveBeenCalledWith(web.uri);
  });
});
