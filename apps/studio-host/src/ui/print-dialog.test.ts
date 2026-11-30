import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageInfo } from '@/core/types';
import { isSafePrintSvgReference, openPrintDialog, printContentHeightPx } from './print-dialog';

class FakeElement {
  id = '';
  className = '';
  textContent: string | null = '';
  hidden = false;
  children: FakeElement[] = [];
  style: Record<string, string> = {};
  tagName: string;
  private attrs = new Map<string, string>();

  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }

  parent?: FakeElement;
  get isConnected() { return Boolean(this.parent); }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = undefined;
  }

  querySelector(_selector: string): FakeElement | null {
    return null;
  }

  querySelectorAll(_selector: string): FakeElement[] {
    return [];
  }
}

class FakeDocument {
  head = new FakeElement('head');
  body = new FakeElement('body');

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  getElementById(id: string): FakeElement | null {
    return findById(this.head, id) ?? findById(this.body, id) ?? null;
  }

  importNode(node: unknown, _deep: boolean): unknown {
    return node;
  }
}

function findById(root: FakeElement, id: string): FakeElement | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

function makeFakeDOMParser(hasParseerror = false) {
  return class {
    parseFromString() {
      return {
        querySelector: (sel: string) => (hasParseerror && sel === 'parsererror' ? {} : null),
        documentElement: {
          tagName: hasParseerror ? 'html' : 'svg',
          querySelectorAll: () => [],
          attributes: [],
        },
      };
    }
  };
}

function pageInfo(overrides: Partial<PageInfo> = {}): PageInfo {
  return {
    pageIndex: 0,
    width: 595,
    height: 842,
    sectionIndex: 0,
    marginLeft: 0,
    marginRight: 0,
    marginTop: 0,
    marginBottom: 0,
    marginHeader: 0,
    marginFooter: 0,
    bodyLeft: 0,
    bodyRight: 595,
    ...overrides,
  };
}

describe('isSafePrintSvgReference', () => {
  it('allows image data URIs emitted by rhwp SVG export', () => {
    expect(isSafePrintSvgReference('data:image/png;base64,AAAA')).toBe(true);
    expect(isSafePrintSvgReference('data:image/svg+xml;base64,PHN2Zy8+')).toBe(true);
  });

  it('rejects scriptable or remote references', () => {
    expect(isSafePrintSvgReference('javascript:alert(1)')).toBe(false);
    expect(isSafePrintSvgReference('https://example.com/image.png')).toBe(false);
  });
});

describe('openPrintDialog', () => {
  let fakeDocument: FakeDocument;
  let printMock: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    fakeDocument = new FakeDocument();
    printMock = vi.fn<() => void>();
    (globalThis as Record<string, unknown>).document = fakeDocument;
    (globalThis as Record<string, unknown>).window = {
      print: printMock,
      setTimeout: vi.fn(() => 0),
      clearTimeout: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    (globalThis as Record<string, unknown>).DOMParser = makeFakeDOMParser();
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb();
      return 0;
    };
  });

  afterEach(() => {
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).DOMParser;
    delete (globalThis as Record<string, unknown>).requestAnimationFrame;
  });

  it('returns immediately when page count is 0', async () => {
    const doc = {
      fileName: 'empty.hwp',
      pageCount: 0,
      getPageInfo: vi.fn(),
      renderPageSvg: vi.fn(),
    };

    await openPrintDialog(doc);

    expect(doc.getPageInfo).not.toHaveBeenCalled();
    expect(doc.renderPageSvg).not.toHaveBeenCalled();
    expect(printMock).not.toHaveBeenCalled();
  });

  it('calls onStatus with progress messages during preparation', async () => {
    const onStatus = vi.fn();
    const doc = {
      fileName: 'test.hwp',
      pageCount: 2,
      getPageInfo: vi.fn(() => pageInfo()),
      renderPageSvg: vi.fn(() => '<svg></svg>'),
    };

    await openPrintDialog(doc, { onStatus, print: printMock });

    expect(onStatus).toHaveBeenCalledWith('인쇄 준비 중... (1/2)');
    expect(onStatus).toHaveBeenCalledWith('인쇄 준비 중... (2/2)');
    expect(onStatus).toHaveBeenCalledWith('인쇄 대화상자를 여는 중...');
  });

  it('renders all pages via renderPageSvg', async () => {
    const doc = {
      fileName: 'test.hwp',
      pageCount: 3,
      getPageInfo: vi.fn(() => pageInfo()),
      renderPageSvg: vi.fn(() => '<svg></svg>'),
    };

    await openPrintDialog(doc, { print: printMock });

    expect(doc.renderPageSvg).toHaveBeenCalledTimes(3);
    expect(doc.renderPageSvg).toHaveBeenCalledWith(0);
    expect(doc.renderPageSvg).toHaveBeenCalledWith(1);
    expect(doc.renderPageSvg).toHaveBeenCalledWith(2);

    const printRoot = fakeDocument.body.children.find((child) => child.id === 'hop-print-root');
    expect(printRoot?.children).toHaveLength(3);
    expect(printRoot?.children.every((page) => (
      page.className === 'hop-print-page'
      && page.children.length === 1
      && page.children[0]?.tagName.toLowerCase() === 'svg'
    ))).toBe(true);
  });

  it('keeps every page box of a multi-page A4 document below the whole-pixel page height', async () => {
    const doc = {
      fileName: 'test.hwp',
      pageCount: 3,
      getPageInfo: vi.fn(() => pageInfo({ width: 793.7066666666667, height: 1122.5066666666667 })),
      renderPageSvg: vi.fn(() => '<svg></svg>'),
    };

    await openPrintDialog(doc, { print: printMock });

    const printStyle = fakeDocument.head.children.find((child) => child.id === 'hop-print-style');
    // 297mm - 0.1mm (1122.14px) still spilled every non-last page onto a blank sheet in WebKit.
    expect(printStyle?.textContent).toContain('height: 1121px;');
    expect(printStyle?.textContent).toContain('@page { size: 210mm 297mm; margin: 0; }');
    expect(printStyle?.textContent).toContain('break-after: page;');
    expect(printStyle?.textContent).toContain('break-after: auto;');
  });

  it('prints once with a synchronous callback and isolates cleanup between jobs', async () => {
    const doc = { fileName: 'a.hwp', pageCount: 1, getPageInfo: () => pageInfo(), renderPageSvg: () => '<svg/>' };
    const events = vi.mocked(window.addEventListener);
    const print = vi.fn();
    await openPrintDialog(doc, { print });
    const cleanupFirstJob = events.mock.calls[0][1] as () => void;
    await openPrintDialog(doc, { print });
    cleanupFirstJob();
    expect(print).toHaveBeenCalledTimes(2);
    expect(printMock).not.toHaveBeenCalled();
    expect(fakeDocument.getElementById('hop-print-root')).not.toBeNull();
    expect(fakeDocument.getElementById('hop-print-style')).not.toBeNull();
  });

  it('opens only the latest job if another request arrives during preparation', async () => {
    const doc = { pageCount: 1, getPageInfo: () => pageInfo(), renderPageSvg: () => '<svg/>' };
    const first = vi.fn();
    await Promise.all([openPrintDialog(doc, { print: first }), openPrintDialog(doc)]);
    expect(first).not.toHaveBeenCalled();
    expect(printMock).toHaveBeenCalledOnce();
  });

  it('removes the print shell if a page cannot be rendered', async () => {
    const doc = { fileName: 'a.hwp', pageCount: 1, getPageInfo: () => pageInfo(),
      renderPageSvg() { throw new Error('render failed'); } };
    await expect(openPrintDialog(doc)).rejects.toThrow('render failed');
    expect(fakeDocument.body.children).toHaveLength(0);
    expect(fakeDocument.head.children).toHaveLength(0);
    expect(printMock).not.toHaveBeenCalled();
  });

  it('rejects malformed SVG gracefully', async () => {
    (globalThis as Record<string, unknown>).DOMParser = makeFakeDOMParser(true);

    const doc = {
      fileName: 'bad.hwp',
      pageCount: 1,
      getPageInfo: vi.fn(() => pageInfo()),
      renderPageSvg: vi.fn(() => '<not-valid-svg>'),
    };

    await openPrintDialog(doc, { print: printMock });

    expect(doc.renderPageSvg).toHaveBeenCalledTimes(1);

    const printRoot = fakeDocument.body.children.find((c) => c.id === 'hop-print-root');
    expect(printRoot).toBeDefined();
    const pageDiv = printRoot!.children.find((c) => c.className === 'hop-print-page');
    expect(pageDiv).toBeDefined();
    expect(pageDiv!.children.length).toBe(0);

    expect(printMock).toHaveBeenCalled();

    const win = (globalThis as Record<string, unknown>).window as Record<string, ReturnType<typeof vi.fn>>;
    expect(win.addEventListener).toHaveBeenCalledWith('afterprint', expect.any(Function), { once: true });
  });
});

describe('printContentHeightPx', () => {
  it.each([
    ['A4 portrait', 1122.5066666666667, 297, 1121],
    ['A4 landscape', 793.7066666666667, 210, 792],
    ['A5 portrait', 793.7066666666667, 210, 792],
    ['B4 portrait', 1375.7466666666667, 364, 1374],
    ['Letter portrait', 1056, 279, 1053],
    ['Legal portrait', 1344, 356, 1343],
  ])('fits %s inside both the document and the declared @page height', (_label, heightPx, heightMm, expected) => {
    const contentHeight = printContentHeightPx(heightPx, heightMm);

    expect(contentHeight).toBe(expected);
    expect(contentHeight).toBeLessThan(heightPx);
    expect(contentHeight).toBeLessThan((heightMm * 96) / 25.4);
    expect(Number.isInteger(contentHeight)).toBe(true);
  });
});
