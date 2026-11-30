import type { PageInfo } from '@/upstream/core';
import { t } from '../hop-i18n';

interface PrintableDocument {
  pageCount: number;
  getPageInfo(pageNum: number): PageInfo;
  renderPageSvg(pageNum: number): string;
}

interface PrintDialogOptions {
  onStatus?(message: string): void;
  print?(): void | Promise<void>;
}

const PRINT_ROOT_ID = 'hop-print-root';
const PRINT_STYLE_ID = 'hop-print-style';
const CSS_PX_PER_MM = 96 / 25.4;
// WebKit (macOS WKWebView) paginates print output on whole CSS pixels. A page box that is
// even a fraction of a pixel taller than that, followed by a forced page break, spills onto
// an extra blank sheet, so keep the box a whole pixel inside the printable page height.
const PRINT_PAGE_HEIGHT_GUARD_PX = 1;

export async function openPrintDialog(
  document: PrintableDocument,
  options: PrintDialogOptions = {},
): Promise<void> {
  const pageCount = document.pageCount;
  if (pageCount === 0) return;

  const pageInfo = document.getPageInfo(0);
  const widthMm = Math.round(pageInfo.width / CSS_PX_PER_MM);
  const heightMm = Math.round(pageInfo.height / CSS_PX_PER_MM);

  const { root, style } = renderPrintDocumentShell({
    widthMm,
    heightMm,
    contentHeightPx: printContentHeightPx(pageInfo.height, heightMm),
  });
  let cleanupTimer: number | undefined;
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    window.clearTimeout(cleanupTimer);
    root.remove();
    style.remove();
  };

  try {
    for (let i = 0; i < pageCount; i += 1) {
      options.onStatus?.(t('hop.status.preparingPrint', { current: i + 1, total: pageCount }));
      appendPrintPage(root, document.renderPageSvg(i));
      if ((i + 1) % 5 === 0 && i + 1 < pageCount) {
        await nextTask();
        if (!root.isConnected) return;
      }
    }

    options.onStatus?.(t('hop.status.openingPrintDialog'));
    await nextFrame();
    if (!root.isConnected) return;
    window.addEventListener('afterprint', cleanup, { once: true });
    if (options.print) await options.print();
    else window.print();
    if (root.isConnected) cleanupTimer = window.setTimeout(cleanup, 5 * 60 * 1000);
  } catch (error) {
    cleanup();
    throw error;
  }
}

// The paper may be the document's exact size or the rounded @page size, whichever is smaller
// (e.g. Legal 355.6mm is declared as 356mm), so stay inside both.
export function printContentHeightPx(pageHeightPx: number, pageHeightMm: number): number {
  const declaredPageHeightPx = pageHeightMm * CSS_PX_PER_MM;
  return Math.floor(Math.min(pageHeightPx, declaredPageHeightPx)) - PRINT_PAGE_HEIGHT_GUARD_PX;
}

function renderPrintDocumentShell(payload: {
  widthMm: number;
  heightMm: number;
  contentHeightPx: number;
}) {
  document.getElementById(PRINT_STYLE_ID)?.remove();
  document.getElementById(PRINT_ROOT_ID)?.remove();

  const style = document.createElement('style');
  style.id = PRINT_STYLE_ID;
  style.textContent = `
  @page { size: ${payload.widthMm}mm ${payload.heightMm}mm; margin: 0; }
  @media screen {
    #${PRINT_ROOT_ID} {
      display: none;
    }
  }
  @media print {
    html,
    body {
      margin: 0 !important;
      padding: 0 !important;
      background: #fff !important;
    }
    body > :not(#${PRINT_ROOT_ID}) {
      display: none !important;
    }
    #${PRINT_ROOT_ID} {
      display: block !important;
      width: ${payload.widthMm}mm;
      margin: 0 !important;
      padding: 0 !important;
      background: #fff !important;
    }
    #${PRINT_ROOT_ID} .hop-print-page {
      width: ${payload.widthMm}mm;
      height: ${payload.contentHeightPx}px;
      margin: 0 !important;
      padding: 0 !important;
      overflow: hidden;
      break-after: page;
      page-break-after: always;
      background: #fff;
    }
    #${PRINT_ROOT_ID} .hop-print-page:last-child {
      break-after: auto;
      page-break-after: auto;
    }
    #${PRINT_ROOT_ID} svg {
      display: block;
      width: 100% !important;
      height: 100% !important;
    }
  }
`;

  const root = document.createElement('div');
  root.id = PRINT_ROOT_ID;
  root.setAttribute('aria-hidden', 'true');

  document.head.appendChild(style);
  document.body.appendChild(root);
  return { root, style };
}

function appendPrintPage(root: HTMLElement, svg: string): void {
  const page = document.createElement('div');
  page.className = 'hop-print-page';
  const svgNode = parsePrintableSvg(svg);
  if (svgNode) page.appendChild(svgNode);
  root.appendChild(page);
}

function parsePrintableSvg(svg: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
  if (parsed.querySelector('parsererror')) return null;

  const svgElement = parsed.documentElement;
  if (svgElement.tagName.toLowerCase() !== 'svg') return null;

  sanitizeSvg(svgElement);
  return document.importNode(svgElement, true) as unknown as SVGSVGElement;
}

function sanitizeSvg(root: Element): void {
  root.querySelectorAll('script, foreignObject, iframe, object, embed, link, meta').forEach((node) => {
    node.remove();
  });

  const elements = [root, ...Array.from(root.querySelectorAll('*'))];
  for (const element of elements) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith('on') || value.includes('javascript:')) {
        element.removeAttribute(attribute.name);
      } else if (['href', 'src', 'xlink:href'].includes(name) && !isSafePrintSvgReference(value)) {
        element.removeAttribute(attribute.name);
      }
    }
  }
}

export function isSafePrintSvgReference(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return normalized === ''
    || normalized.startsWith('#')
    || normalized.startsWith('data:image/png;')
    || normalized.startsWith('data:image/jpeg;')
    || normalized.startsWith('data:image/jpg;')
    || normalized.startsWith('data:image/gif;')
    || normalized.startsWith('data:image/webp;')
    || normalized.startsWith('data:image/bmp;')
    || normalized.startsWith('data:image/svg+xml;');
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
