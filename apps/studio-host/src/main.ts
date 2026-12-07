import { t } from './hop-i18n';
import { createBridge, isTauriRuntime } from '@/core/bridge-factory';
import {
  applyDesktopChromePlatformState,
  installNonEditorContextMenuGuards,
} from '@/core/desktop-chrome';
import { DocumentDirtyState, EventBus, initThemeSync } from '@/upstream/core';
import type { DocumentInfo } from '@/upstream/core';
import { createDesktopDocument, setupDesktopEvents } from '@/core/desktop-events';
import { detectDesktopPlatform, hasPrimaryModifier, hydrateDesktopPlatform } from '@/core/platform';
import { CanvasView, Ruler } from '@/upstream/view';
import {
  CellSelectionRenderer,
  InputHandler,
  TableObjectRenderer,
  TableResizeRenderer,
} from '@/upstream/editor';
import { Toolbar } from '@/ui/toolbar';
import { CommandPalette, MenuBar, MODAL_DIALOG_CLOSED_EVENT, initStyleToolbarOverflow } from '@/upstream/ui';
import { loadWebFonts } from '@/core/font-loader';
import { loadStoredLocalFonts } from '@/core/local-fonts';
import { isSupportedDocumentPath } from '@/core/document-files';
import { loadDocumentForOpen } from './core/document-open';
import { HopContextMenu } from './host/context-menu';
import { initToolbarLabels } from './host/toolbar-labels';
import { initLanguageMenu } from './host/language';
import { confirmSaveBeforeReplacingDocument } from '@/upstream/commands';
import { enhanceCustomSelects } from '@/ui/custom-select';
import { UpdateNotice, type UpdateNoticeActions } from '@/ui/update-notice';
import { HomeScreen } from '@/ui/home-screen';
import type { DesktopBridgeApi } from '@/core/tauri-bridge';
import { createCommandRuntime } from './host/command-runtime';
import { createRendererSession } from './host/renderer-session';
import { installImagePaste } from './host/image-paste';

const wasm = createBridge();
const eventBus = new EventBus();
const documentState = new DocumentDirtyState(eventBus);
const rendererSession = createRendererSession();
initToolbarLabels();
initLanguageMenu();
documentState.installBeforeUnload(window);
initThemeSync((effective, mode) => {
  eventBus.emit('theme-changed', { mode, effective });
  eventBus.emit('command-state-changed');
});
let desktopPlatform = detectDesktopPlatform();

type DirtyAwareBridge = {
  markDocumentDirty?(): void;
  hasUnsavedChanges?(): boolean;
};

// E2E 테스트용 전역 노출 (개발 모드 전용)
if (import.meta.env.DEV) {
  (window as any).__wasm = wasm;
  (window as any).__eventBus = eventBus;
  (window as any).__documentState = documentState;
}
let canvasView: CanvasView | null = null;
let inputHandler: InputHandler | null = null;
let toolbar: Toolbar | null = null;
let ruler: Ruler | null = null;
let homeScreen: HomeScreen | null = null;

// 상태 바 요소
const sbMessage = () => document.getElementById('sb-message')!;
const sbPage = () => document.getElementById('sb-page')!;
const sbSection = () => document.getElementById('sb-section')!;
const sbZoomVal = () => document.getElementById('sb-zoom-val')!;
const ZOOM_STEP = 0.1;
const DOCUMENT_ZOOM_KEY = 'hop.document-zoom';
let desktopZoomReady = false;

function readDocumentZoom(): number | undefined {
  try {
    const zoom = Number(localStorage.getItem(DOCUMENT_ZOOM_KEY));
    if (Number.isFinite(zoom) && zoom > 0) return zoom;
  } catch { /* Storage may be unavailable. */ }
}

const commandRuntime = createCommandRuntime({
  wasm,
  eventBus,
  documentState,
  getInputHandler: () => inputHandler,
  getCanvasView: () => canvasView,
  setStatusMessage: (message) => { sbMessage().textContent = message; },
});
const { dispatcher, registry, services: commandServices } = commandRuntime;

document.addEventListener(MODAL_DIALOG_CLOSED_EVENT, () => {
  if (inputHandler?.isActive()) inputHandler.focus();
});

async function initialize(): Promise<void> {
  const msg = sbMessage();
  try {
    const tauriRuntime = isTauriRuntime();
    desktopPlatform = await hydrateDesktopPlatform();
    applyDesktopChromePlatformState(document, desktopPlatform);
    msg.textContent = t('hop.status.loadingWebFonts');
    await loadStoredLocalFonts().catch(() => null);
    await loadWebFonts([]);  // CSS @font-face 등록 + CRITICAL 폰트만 로드
    msg.textContent = t('hop.status.loadingEngine');
    await wasm.initialize();
    msg.textContent = t('hop.status.chooseFile');

    const container = document.getElementById('scroll-container')!;
    canvasView = new CanvasView(container, wasm, eventBus, rendererSession);
    homeScreen = new HomeScreen(container, wasm, {
      openFile: () => {
        dispatcher.dispatch('file:open');
      },
      createNewDocument: () => {
        dispatcher.dispatch('file:new-doc');
      },
      onDocumentLoaded: (payload) => {
        eventBus.emit('desktop-document-loaded', payload);
      },
      setMessage: (message) => {
        sbMessage().textContent = message;
      },
    });

    // 눈금자 초기화
    ruler = new Ruler(
      document.getElementById('h-ruler') as HTMLCanvasElement,
      document.getElementById('v-ruler') as HTMLCanvasElement,
      container,
      eventBus,
      wasm,
      canvasView.getVirtualScroll(),
      canvasView.getViewportManager(),
    );

    inputHandler = new InputHandler(
      container, wasm, eventBus,
      canvasView.getVirtualScroll(),
      canvasView.getViewportManager(),
    );
    inputHandler.setEditMode(commandRuntime.getEditMode());
    installImagePaste(container, {
      input: inputHandler, wasm, eventBus,
      onError: () => { sbMessage().textContent = t('hop.status.imagePasteFailed'); },
    });

    toolbar = new Toolbar(document.getElementById('style-bar')!, wasm, eventBus, dispatcher);
    initStyleToolbarOverflow(document.getElementById('style-bar'));
    toolbar.setEnabled(false);

    // InputHandler에 커맨드 디스패처 및 컨텍스트 메뉴 주입
    inputHandler.setDispatcher(dispatcher);
    inputHandler.setContextMenu(new HopContextMenu(dispatcher, registry));
    inputHandler.setCommandPalette(new CommandPalette(registry, dispatcher));
    inputHandler.setCellSelectionRenderer(
      new CellSelectionRenderer(container, canvasView.getVirtualScroll()),
    );
    inputHandler.setTableObjectRenderer(
      new TableObjectRenderer(container, canvasView.getVirtualScroll()),
    );
    inputHandler.setTableResizeRenderer(
      new TableResizeRenderer(container, canvasView.getVirtualScroll()),
    );
    inputHandler.setPictureObjectRenderer(
      new TableObjectRenderer(container, canvasView.getVirtualScroll(), true),
    );

    enhanceCustomSelects(document);

    new MenuBar(document.getElementById('menu-bar')!, eventBus, dispatcher, registry);
    installNonEditorContextMenuGuards(document);

    // 툴바 내 data-cmd 버튼 클릭 → 커맨드 디스패치
    document.querySelectorAll('.tb-btn[data-cmd]').forEach(btn => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const cmd = (btn as HTMLElement).dataset.cmd;
        if (cmd) dispatcher.dispatch(cmd, { anchorEl: btn as HTMLElement });
      });
    });

    // 스플릿 버튼 드롭다운 메뉴
    document.querySelectorAll('.tb-split').forEach(split => {
      const arrow = split.querySelector('.tb-split-arrow');
      if (arrow) {
        arrow.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          // 다른 열린 메뉴 닫기
          document.querySelectorAll('.tb-split.open').forEach(s => {
            if (s !== split) s.classList.remove('open');
          });
          split.classList.toggle('open');
        });
      }
      split.querySelectorAll('.tb-split-item[data-cmd]').forEach(item => {
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          split.classList.remove('open');
          const cmd = (item as HTMLElement).dataset.cmd;
          if (cmd) dispatcher.dispatch(cmd, { anchorEl: item as HTMLElement });
        });
      });
    });
    // 외부 클릭 시 스플릿 메뉴 닫기
    document.addEventListener('mousedown', () => {
      document.querySelectorAll('.tb-split.open').forEach(s => s.classList.remove('open'));
    });

    setupFileInput();
    setupZoomControls();
    setupEventListeners();
    setupGlobalShortcuts();
    const updateNotice = tauriRuntime
      ? new UpdateNotice(updateNoticeActions(wasm))
      : null;
    void setupDesktopEvents({
      bridge: wasm,
      dispatcher,
      eventBus,
      setMessage: (message) => {
        sbMessage().textContent = message;
      },
      onUpdateState: (state) => {
        updateNotice?.setState(state);
      },
    }).catch((error) => {
      console.error('[main] desktop event setup failed:', error);
    }).finally(() => {
      void homeScreen?.refresh(wasm.pageCount > 0);
    });

    // E2E 테스트용 전역 노출 (개발 모드 전용)
    if (import.meta.env.DEV) {
      (window as any).__inputHandler = inputHandler;
      (window as any).__canvasView = canvasView;
    }
  } catch (error) {
    msg.textContent = t('hop.status.engineInitFailed', { error: String(error) });
    console.error('[main] 문서 엔진 초기화 실패:', error);
  }
}

function updateNoticeActions(bridge: unknown): UpdateNoticeActions {
  const desktop = bridge as Partial<
    Pick<DesktopBridgeApi, 'startUpdateInstall' | 'restartToApplyUpdate'>
  >;

  return {
    startUpdateInstall: desktop.startUpdateInstall
      ? () => desktop.startUpdateInstall!()
      : undefined,
    restartToApplyUpdate: desktop.restartToApplyUpdate
      ? () => desktop.restartToApplyUpdate!()
      : undefined,
  };
}

/**
 * 전역 단축키 핸들러 — InputHandler.active 여부와 무관하게 동작해야 하는 단축키.
 * 예: 문서 미로드 상태에서도 Alt+N(새 문서), Ctrl+O(열기) 등.
 */
function setupGlobalShortcuts(): void {
  document.addEventListener('keydown', (e) => {
    // input/textarea 등 편집 가능 요소 내부에서는 무시
    const target = e.target as HTMLElement;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      target.isContentEditable
    ) {
      return;
    }
    // InputHandler가 활성 상태이면 자체 처리에 맡김
    if (inputHandler?.isActive()) return;

    const primaryModifier = hasPrimaryModifier(e, desktopPlatform);

    // Alt+N / Alt+ㅜ → 새 문서 (문서 미로드 상태에서도 동작)
    if (e.altKey && !primaryModifier && !e.shiftKey) {
      if (e.key === 'n' || e.key === 'N' || e.key === 'ㅜ') {
        e.preventDefault();
        dispatcher.dispatch('file:new-doc');
        return;
      }
    }

    if (primaryModifier) {
      let commandId: string | null = null;
      const key = e.key.toLowerCase();
      if (e.shiftKey && !e.altKey && key === 'n') commandId = 'file:new-window';
      else if (!e.shiftKey && e.altKey && key === 'o') commandId = 'file:open-recent';
      else if (!e.shiftKey && !e.altKey && key === 'o') commandId = 'file:open';
      else if (!e.shiftKey && !e.altKey && key === 's') commandId = 'file:save';
      else if (e.shiftKey && !e.altKey && key === 's') commandId = 'file:save-as';
      else if (!e.shiftKey && !e.altKey && key === 'p') commandId = 'file:print';

      if (commandId) {
        e.preventDefault();
        dispatcher.dispatch(commandId);
      }
    }
  }, false);
}

function setupFileInput(): void {
  const fileInput = document.getElementById('file-input') as HTMLInputElement;

  fileInput.addEventListener('change', async (e) => {
    const input = e.target as HTMLInputElement;
    const skipUnsavedGuard = input.dataset.skipUnsavedGuard === 'true';
    delete input.dataset.skipUnsavedGuard;
    const file = input.files?.[0];
    if (!file) return;
    if (!isSupportedDocumentPath(file.name)) {
      alert(t('hop.status.onlyHwpSupported'));
      fileInput.value = '';
      return;
    }
    await loadFile(file, { skipUnsavedGuard });
    fileInput.value = '';
  });

  // 문서 전체에서 브라우저 기본 드롭 동작 방지 (파일 열기/다운로드 방지)
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop', (e) => e.preventDefault());

  // 드래그 앤 드롭 지원 (scroll-container 영역)
  const container = document.getElementById('scroll-container')!;
  container.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (isTauriRuntime()) return;
    container.classList.add('drag-over');
  });
  container.addEventListener('dragleave', () => {
    container.classList.remove('drag-over');
  });
  container.addEventListener('drop', async (e) => {
    e.preventDefault();
    container.classList.remove('drag-over');
    if (isTauriRuntime()) return;
    const file = e.dataTransfer?.files[0];
    if (!file) return;
    if (!isSupportedDocumentPath(file.name)) {
      alert(t('hop.status.onlyHwpSupported'));
      return;
    }
    await loadFile(file);
  });
}

function setupZoomControls(): void {
  if (!canvasView) return;
  const vm = canvasView.getViewportManager();
  const applyIncrementalZoom = (direction: 1 | -1) => {
    vm.setZoom(vm.getZoom() + ZOOM_STEP * direction);
  };

  if (isTauriRuntime() && desktopPlatform === 'windows') {
    document.addEventListener(
      'wheel',
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;

        // On Windows WebView2, enabling pinch zoom support can also reopen page zoom.
        // Capture and reroute modified wheel gestures to document zoom before the
        // embedded browser consumes them as native page scaling.
        e.preventDefault();
        e.stopPropagation();

        if (wasm.pageCount === 0) return;
        applyIncrementalZoom(e.deltaY < 0 ? 1 : -1);
      },
      { capture: true, passive: false },
    );
  }

  document.getElementById('sb-zoom-in')!.addEventListener('click', () => {
    applyIncrementalZoom(1);
  });
  document.getElementById('sb-zoom-out')!.addEventListener('click', () => {
    applyIncrementalZoom(-1);
  });

  // 현재 쪽 배치를 반영하는 upstream 맞춤 계산을 메뉴와 공유한다.
  document.getElementById('sb-zoom-fit-width')!.addEventListener('click', () => {
    dispatcher.dispatch('view:zoom-fit-width');
  });
  document.getElementById('sb-zoom-fit')!.addEventListener('click', () => {
    dispatcher.dispatch('view:zoom-fit-page');
  });

  // 배율과 쪽 배치는 upstream의 같은 대화상자에서 변경한다.
  sbZoomVal().addEventListener('click', () => dispatcher.dispatch('view:zoom-dialog'));

  document.addEventListener('keydown', (e) => {
    if (!e.ctrlKey && !e.metaKey) return;
    if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      applyIncrementalZoom(1);
    } else if (e.key === '-') {
      e.preventDefault();
      applyIncrementalZoom(-1);
    } else if (e.key === '0') {
      e.preventDefault();
      vm.setZoom(1.0);
    }
  });
}

let totalSections = 1;

function setupEventListeners(): void {
  eventBus.on('document-changed', (reason) => {
    documentState.markDirty(typeof reason === 'string' ? reason : 'document-changed');
  });

  eventBus.on('document-mutated', (reason) => {
    documentState.markDirty(typeof reason === 'string' ? reason : 'document-mutated');
  });

  eventBus.on('document-dirty-changed', (payload) => {
    const dirty = typeof payload === 'object' && payload !== null && 'dirty' in payload
      ? Boolean((payload as { dirty: unknown }).dirty)
      : documentState.isDirty();
    if (!dirty) {
      eventBus.emit('command-state-changed');
      return;
    }
    const bridge = wasm as DirtyAwareBridge;
    const wasDirty = bridge.hasUnsavedChanges?.() ?? false;
    bridge.markDocumentDirty?.();
    if (!wasDirty && bridge.hasUnsavedChanges?.()) {
      sbMessage().textContent = t('hop.status.modified');
    }
    eventBus.emit('command-state-changed');
  });

  eventBus.on('current-page-changed', (page, _total) => {
    const pageIdx = page as number;
    sbPage().textContent = t('ui.sbPage.text', { p1: pageIdx + 1, p2: String(_total) });

    // 구역 정보: 현재 페이지의 sectionIndex로 갱신
    if (wasm.pageCount > 0) {
      try {
        const pageInfo = wasm.getPageInfo(pageIdx);
        sbSection().textContent = t('ui.sbSection.text', { p1: pageInfo.sectionIndex + 1, p2: totalSections });
      } catch { /* 무시 */ }
    }
  });

  eventBus.on('zoom-level-display', (zoom) => {
    sbZoomVal().textContent = `${Math.round((zoom as number) * 100)}%`;
    if (!desktopZoomReady || canvasView?.getViewportManager().isZoomAnimating()) return;
    try { localStorage.setItem(DOCUMENT_ZOOM_KEY, String(zoom)); }
    catch { /* Keep zoom controls usable when storage is unavailable. */ }
  });

  // 삽입/수정 모드 토글
  eventBus.on('insert-mode-changed', (insertMode) => {
    document.getElementById('sb-mode')!.textContent = (insertMode as boolean) ? t('ui.sbMode.label') : t('ui.sbMode.label.overwrite');
  });

  // 필드 정보 표시
  const sbField = document.getElementById('sb-field');
  eventBus.on('field-info-changed', (info) => {
    if (!sbField) return;
    const fi = info as { fieldId: number; fieldType: string; guideName?: string } | null;
    if (fi) {
      const label = fi.guideName || `#${fi.fieldId}`;
      sbField.textContent = t('hop.status.field', { label });
      sbField.style.display = '';
    } else {
      sbField.textContent = '';
      sbField.style.display = 'none';
    }
  });

  // 개체 선택 시 회전/대칭 버튼 그룹 표시/숨김
  const rotateGroup = document.querySelector('.tb-rotate-group') as HTMLElement | null;
  if (rotateGroup) {
    eventBus.on('picture-object-selection-changed', (selected) => {
      rotateGroup.style.display = (selected as boolean) ? '' : 'none';
    });
  }

  // 머리말/꼬리말 편집 모드 시 도구상자 전환 + 본문 dimming
  const hfGroup = document.querySelector('.tb-headerfooter-group') as HTMLElement | null;
  const hfLabel = hfGroup?.querySelector('.tb-hf-label') as HTMLElement | null;
  const defaultTbGroups = document.querySelectorAll('#icon-toolbar > .tb-group:not(.tb-headerfooter-group):not(.tb-rotate-group), #icon-toolbar > .tb-sep');
  const scrollContainer = document.getElementById('scroll-container');
  const styleBar = document.getElementById('style-bar');

  eventBus.on('headerFooterModeChanged', (mode) => {
    const isActive = (mode as string) !== 'none';
    // 도구상자 전환
    if (hfGroup) {
      hfGroup.style.display = isActive ? '' : 'none';
    }
    if (hfLabel) {
      hfLabel.textContent = (mode as string) === 'header' ? t('hop.hf.header') : (mode as string) === 'footer' ? t('hop.hf.footer') : '';
    }
    defaultTbGroups.forEach((el) => {
      (el as HTMLElement).style.display = isActive ? 'none' : '';
    });
    // 서식 도구 모음은 머리말/꼬리말 편집 시에도 유지 (문단/글자 모양 설정 필요)
    // 본문 dimming
    if (scrollContainer) {
      if (isActive) {
        scrollContainer.classList.add('hf-editing');
      } else {
        scrollContainer.classList.remove('hf-editing');
      }
    }
  });
}

/** 문서 초기화 공통 시퀀스 (loadFile, createNewDocument 양쪽에서 사용) */
async function initializeDocument(
  docInfo: DocumentInfo,
  displayName: string,
): Promise<void> {
  const msg = sbMessage();
  try {
    eventBus.emit('document-swapped');
    canvasView?.prepareDocumentLoad();
    if (docInfo.fontsUsed?.length) {
      await loadWebFonts(docInfo.fontsUsed, (loaded, total) => {
        msg.textContent = t('hop.status.loadingFonts', { loaded, total });
      });
    }
    msg.textContent = displayName;
    totalSections = docInfo.sectionCount ?? 1;
    sbSection().textContent = t('ui.sbSection.text', { p1: 1, p2: totalSections });
    void homeScreen?.refresh(true);
    inputHandler?.deactivate();
    const desktopViewport = isTauriRuntime() ? canvasView?.getViewportManager() : undefined;
    const savedZoom = desktopViewport && !desktopZoomReady ? readDocumentZoom() : undefined;
    const desktopZoom = savedZoom ?? desktopViewport?.getZoom();
    desktopZoomReady = false;
    await canvasView?.loadDocument();
    // Keep the desktop zoom even if loading applied upstream's narrow-window auto-fit.
    if (desktopViewport && desktopZoom !== undefined) {
      desktopViewport.setZoom(desktopZoom);
      desktopZoomReady = true;
    }
    toolbar?.setEnabled(true);
    toolbar?.initFontDropdown(docInfo.fontsUsed);
    toolbar?.initStyleDropdown();
    inputHandler?.activateWithCaretPosition();

    documentState.markClean('document-initialized');
  } catch (error) {
    console.error('[initDoc] 오류:', error);
    if (window.innerWidth < 768) alert(t('hop.status.initError', { error: String(error) }));
  }
}

async function canReplaceCurrentDocument(skipUnsavedGuard?: boolean): Promise<boolean> {
  return skipUnsavedGuard === true || await confirmSaveBeforeReplacingDocument(commandServices);
}

let documentReplacementPending = false;

async function loadFile(file: File, options: { skipUnsavedGuard?: boolean } = {}): Promise<void> {
  if (documentReplacementPending) return;
  documentReplacementPending = true;
  const msg = sbMessage();
  const previousMessage = msg.textContent;
  try {
    if (!await canReplaceCurrentDocument(options.skipUnsavedGuard)) return;

    msg.textContent = t('hop.status.loadingFile');
    const startTime = performance.now();
    const data = new Uint8Array(await file.arrayBuffer());
    const docInfo = await loadDocumentForOpen(wasm, data, file.name);
    if (!docInfo) {
      msg.textContent = previousMessage;
      return;
    }
    const elapsed = performance.now() - startTime;
    await initializeDocument(
      docInfo,
      t('ui.sbMessage.filePagesTimed', { p1: file.name, p2: docInfo.pageCount, p3: elapsed.toFixed(1) }),
    );
  } catch (error) {
    const errMsg = t('hop.status.fileLoadFailed', { error: String(error) });
    msg.textContent = errMsg;
    console.error('[main] 파일 로드 실패:', error);
    // 모바일에서 상태 메시지가 숨겨질 수 있으므로 alert으로도 표시
    if (window.innerWidth < 768) alert(errMsg);
  } finally {
    documentReplacementPending = false;
  }
}

async function createNewDocument(): Promise<void> {
  if (documentReplacementPending) return;
  documentReplacementPending = true;
  const msg = sbMessage();
  try {
    msg.textContent = t('hop.status.creatingDocument');
    const payload = await createDesktopDocument(wasm);
    if (payload) {
      await initializeDocument(payload.docInfo, payload.message);
      return;
    }
    if (isTauriRuntime() || !await canReplaceCurrentDocument()) return;

    const docInfo = wasm.createNewDocument();
    await initializeDocument(docInfo, t('ui.sbMessage.newDocPages', { p1: docInfo.pageCount }));
  } catch (error) {
    msg.textContent = t('hop.status.createDocumentFailed', { error: String(error) });
    console.error('[main] 새 문서 생성 실패:', error);
  } finally {
    documentReplacementPending = false;
  }
}

// 커맨드에서 새 문서 생성 호출
eventBus.on('create-new-document', () => { createNewDocument(); });
eventBus.on('desktop-document-loaded', (payload) => {
  const p = payload as { docInfo: DocumentInfo; message: string };
  initializeDocument(p.docInfo, p.message);
});
eventBus.on('desktop-document-saved', () => {
  documentState.markClean('save');
  sbMessage().textContent = t('hop.status.saved');
});
eventBus.on('desktop-status', (message) => {
  sbMessage().textContent = String(message);
});

// 수식 더블클릭 → 수식 편집 대화상자
eventBus.on('equation-edit-request', () => {
  dispatcher.dispatch('insert:equation-edit');
});

initialize();
