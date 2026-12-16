import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { showMessage, embedMessage, hideMessage, resetMessage } from './message-manager';
import { rendererBaseUrl, rendererOrigin, warnOfFrameOnAnotherOrigin } from '../services/settings';
import type { GistMessage } from '../types';

const mockGist = vi.hoisted(() => ({
  config: {
    env: 'prod' as const,
    siteId: 'test-site',
    dataCenter: 'us',
    isPreviewSession: false,
  },
  overlayInstanceId: null as string | null,
  currentMessages: [] as GistMessage[],
  isDocumentVisible: true,
  messageShown: vi.fn(),
  messageDismissed: vi.fn(),
  messageAction: vi.fn(),
  messageError: vi.fn(),
  showMessage: vi.fn(),
  events: { dispatch: vi.fn() },
}));

vi.mock('../utilities/log', () => ({ log: vi.fn() }));
vi.mock('../services/log-service', () => ({
  logMessageView: vi.fn(() => Promise.resolve({ status: 200 })),
  logUserMessageView: vi.fn(() => Promise.resolve({ status: 200 })),
}));
vi.mock('uuid', () => ({ v4: vi.fn(() => 'mock-uuid') }));
vi.mock('../services/settings', () => ({
  rendererBaseUrl: vi.fn(() => 'https://view.test'),
  rendererOrigin: vi.fn(() => 'https://renderer.test'),
  warnOfFrameOnAnotherOrigin: vi.fn(),
  settings: {
    RENDERER_HOST: {
      prod: 'https://renderer.test',
      dev: 'https://renderer.test',
      local: 'http://localhost',
    },
    ENGINE_API_ENDPOINT: {
      prod: 'https://api.test',
      dev: 'https://api.test',
      local: 'http://localhost',
    },
    GIST_VIEW_ENDPOINT: {
      prod: 'https://view.test',
      dev: 'https://view.test',
      local: 'http://localhost',
    },
  },
}));
vi.mock('./message-component-manager', () => ({
  loadOverlayComponent: vi.fn(),
  showOverlayComponent: vi.fn(),
  hideOverlayComponent: vi.fn(() => Promise.resolve()),
  removeOverlayComponent: vi.fn(),
  loadEmbedComponent: vi.fn(),
  showEmbedComponent: vi.fn(),
  hideEmbedComponent: vi.fn(),
  resizeComponent: vi.fn(),
  resizeTooltipComponent: vi.fn(),
  elementHasHeight: vi.fn(() => false),
  changeOverlayTitle: vi.fn(),
  sendDisplaySettingsToIframe: vi.fn(),
  sendShowStepToIframe: vi.fn(),
  loadTooltipComponent: vi.fn(),
  showTooltipComponent: vi.fn(() => Promise.resolve(true)),
  hideTooltipComponent: vi.fn(),
  applyTooltipAppearance: vi.fn(),
}));
vi.mock('./gist-properties-manager', () => ({
  resolveMessageProperties: vi.fn(() => ({
    isInlineElement: false,
    elementId: '',
    hasRouteRule: false,
    routeRule: '',
    position: '',
    hasPosition: false,
    tooltipPosition: '',
    hasTooltipPosition: false,
    tooltipArrowColor: '#fff',
    shouldScale: false,
    campaignId: null,
    messageWidth: 414,
    overlayColor: '#00000033',
    persistent: false,
    exitClick: false,
    hasCustomWidth: false,
    isEmbed: false,
    embedFrequency: 'always' as const,
    embedLogView: false,
  })),
}));
vi.mock('./page-component-manager', () => ({
  positions: ['x-gist-top'],
  addPageElement: vi.fn(),
}));
vi.mock('./custom-attribute-manager', () => ({
  getAllCustomAttributes: vi.fn(() => new Map()),
}));
vi.mock('./queue-manager', () => ({
  checkMessageQueue: vi.fn(),
}));
vi.mock('./embed-manager', () => ({
  recordEmbedShown: vi.fn(),
  recordEmbedDismissed: vi.fn(),
  snoozeEmbed: vi.fn(),
  releaseEmbedClaim: vi.fn(),
}));
vi.mock('./message-broadcast-manager', () => ({
  isMessageBroadcast: vi.fn(() => false),
  markBroadcastAsSeen: vi.fn(),
  markBroadcastAsDismissed: vi.fn(),
  isShowAlwaysBroadcast: vi.fn(() => false),
}));
vi.mock('./message-user-queue-manager', () => ({
  markUserQueueMessageAsSeen: vi.fn(),
  saveMessageState: vi.fn(),
  clearMessageState: vi.fn(),
  setMessageLoaded: vi.fn(),
  setMessageSnoozed: vi.fn(),
}));
// Keeps the real matchesPageUrl so cross-page decision tests exercise the
// actual pathname semantics; everything else stays mocked as before.
vi.mock('../utilities/message-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utilities/message-utils')>();
  return {
    ...actual,
    fetchMessageByInstanceId: vi.fn(),
    fetchMessageByElementId: vi.fn(() => null),
    isQueueIdAlreadyShowing: vi.fn(() => false),
    removeMessageByInstanceId: vi.fn(),
    updateMessageByInstanceId: vi.fn(),
    hasDisplayChanged: vi.fn(() => false),
    applyDisplaySettings: vi.fn(),
    getCurrentDisplayType: vi.fn(() => 'modal'),
  };
});
vi.mock('./preview-bar-manager', () => ({
  updatePreviewBarMessage: vi.fn(),
  updatePreviewBarStep: vi.fn(),
  clearPreviewBarMessage: vi.fn(),
  flushPreviewDisplaySettings: vi.fn(() => Promise.resolve()),
}));
// Real module (for withPreviewSession) with the constants passed through; the
// preview token it reads comes from the user-manager mock below.
vi.mock('../utilities/preview-mode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utilities/preview-mode')>();
  return { ...actual };
});
vi.mock('./user-manager', () => ({
  getUserToken: vi.fn(() => 'preview-token-123'),
  clearUserToken: vi.fn(),
  setUserToken: vi.fn(),
}));

vi.mock('../gist', () => ({ default: mockGist }));

describe('message-manager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGist.overlayInstanceId = null;
    mockGist.currentMessages = [];
    mockGist.isDocumentVisible = true;
    mockGist.config.isPreviewSession = false;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('showMessage loads renderer without coi flag on regular pages', async () => {
    const { loadOverlayComponent } = await import('./message-component-manager');
    const message: GistMessage = { messageId: 'msg-1' };
    await showMessage(message);

    expect(vi.mocked(loadOverlayComponent)).toHaveBeenCalledWith(
      'https://view.test/index.html',
      message,
      expect.anything(),
      null
    );
  });

  it('showMessage loads renderer with coi flag on cross-origin-isolated pages', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    const { loadOverlayComponent } = await import('./message-component-manager');
    const message: GistMessage = { messageId: 'msg-1' };
    await showMessage(message);

    expect(vi.mocked(loadOverlayComponent)).toHaveBeenCalledWith(
      'https://view.test/index.html?coi=1',
      message,
      expect.anything(),
      null
    );
  });

  it('embedMessage loads renderer with coi flag on cross-origin-isolated pages', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    const { loadEmbedComponent } = await import('./message-component-manager');
    const message: GistMessage = { messageId: 'msg-1' };
    embedMessage(message, 'my-element');

    expect(vi.mocked(loadEmbedComponent)).toHaveBeenCalledWith(
      'my-element',
      'https://view.test/index.html?coi=1',
      message,
      expect.anything(),
      null
    );
  });

  describe('with custom endpoints, as behind a reverse proxy', () => {
    const PROXY = 'https://cio.example.com';

    afterEach(async () => {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      vi.mocked(fetchMessageByInstanceId).mockReset();
      vi.mocked(rendererBaseUrl).mockReset();
      vi.mocked(rendererOrigin).mockReset();
    });

    // Shows a message, then has its frame report that it loaded, from `origin`.
    async function showMessageLoadedFrom(origin: string): Promise<GistMessage> {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      const message: GistMessage = { messageId: 'msg-1' };
      await showMessage(message);
      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            gist: {
              method: 'routeLoaded',
              instanceId: message.instanceId,
              parameters: { route: 'msg-1' },
            },
          },
          origin,
        })
      );
      await vi.dynamicImportSettled();
      return message;
    }

    // The renderer ignores its load options unless `endpoint` is a string, so a
    // proxied setup still hands it the env's engine host, which only legacy
    // messages call.
    it("loads the message frame from the renderer endpoint, and hands the renderer the env's engine host", async () => {
      vi.mocked(rendererBaseUrl).mockReturnValue(`${PROXY}/renderer/3.0`);
      const { loadOverlayComponent } = await import('./message-component-manager');
      const message: GistMessage = { messageId: 'msg-1' };

      await showMessage(message);

      expect(vi.mocked(loadOverlayComponent)).toHaveBeenCalledWith(
        `${PROXY}/renderer/3.0/index.html`,
        message,
        expect.objectContaining({ endpoint: 'https://api.test' }),
        null
      );
    });

    it("acts on a frame's events from the custom renderer's origin", async () => {
      vi.mocked(rendererOrigin).mockReturnValue(PROXY);
      const { showOverlayComponent } = await import('./message-component-manager');

      const message = await showMessageLoadedFrom(PROXY);

      expect(showOverlayComponent).toHaveBeenCalledWith(message);
      expect(mockGist.messageShown).toHaveBeenCalledWith(message);
      expect(warnOfFrameOnAnotherOrigin).not.toHaveBeenCalled();
    });

    it('drops the events of a frame on any other origin, and warns of it', async () => {
      vi.mocked(rendererOrigin).mockReturnValue(PROXY);
      const { showOverlayComponent } = await import('./message-component-manager');

      // The env's renderer host, where the frame lands when a proxy passes the
      // renderer's redirect through to the browser.
      await showMessageLoadedFrom('https://renderer.test');

      expect(showOverlayComponent).not.toHaveBeenCalled();
      expect(mockGist.messageShown).not.toHaveBeenCalled();
      expect(warnOfFrameOnAnotherOrigin).toHaveBeenCalledWith('https://renderer.test');
    });

    it('leaves alone messages without gist data, which other frames and extensions post', async () => {
      vi.mocked(rendererOrigin).mockReturnValue(PROXY);
      await showMessage({ messageId: 'msg-1' });

      window.dispatchEvent(
        new MessageEvent('message', {
          data: { type: 'extension-ping' },
          origin: 'https://extension.example.com',
        })
      );
      await vi.dynamicImportSettled();

      expect(warnOfFrameOnAnotherOrigin).not.toHaveBeenCalled();
    });
  });

  it('embedMessage assigns instanceId, sets overlay: false, stores elementId', () => {
    const message: GistMessage = { messageId: 'msg-1' };
    const result = embedMessage(message, 'my-element');

    expect(result).toBe(message);
    expect(message.instanceId).toBe('mock-uuid');
    expect(message.overlay).toBe(false);
    expect(message.elementId).toBe('my-element');
    expect(mockGist.currentMessages).toContain(message);
  });

  it('showMessage assigns instanceId, sets overlay: true, pushes to currentMessages', async () => {
    const message: GistMessage = { messageId: 'msg-1' };
    const result = await showMessage(message);

    expect(result).toBe(message);
    expect(message.instanceId).toBe('mock-uuid');
    expect(message.overlay).toBe(true);
    expect(mockGist.currentMessages).toContain(message);
    expect(mockGist.overlayInstanceId).toBe('mock-uuid');
  });

  it('showMessage returns null when document is hidden', async () => {
    mockGist.isDocumentVisible = false;
    const message: GistMessage = { messageId: 'msg-1' };
    const result = await showMessage(message);

    expect(result).toBeNull();
    expect(mockGist.currentMessages).toHaveLength(0);
  });

  it('showMessage returns null when queueId is already showing', async () => {
    const { isQueueIdAlreadyShowing } = await import('../utilities/message-utils');
    vi.mocked(isQueueIdAlreadyShowing).mockReturnValue(true);
    const message: GistMessage = { messageId: 'msg-1', queueId: 'q-1' };
    const result = await showMessage(message);

    expect(result).toBeNull();
    expect(mockGist.currentMessages).toHaveLength(0);
  });

  it('showMessage returns null when overlay is already active', async () => {
    mockGist.overlayInstanceId = 'existing-overlay';
    const message: GistMessage = { messageId: 'msg-1' };
    const result = await showMessage(message);

    expect(result).toBeNull();
    expect(mockGist.currentMessages).toHaveLength(0);
  });

  it('embedMessage returns null if elementId already has a message', async () => {
    const { fetchMessageByElementId } = await import('../utilities/message-utils');
    vi.mocked(fetchMessageByElementId).mockReturnValue({
      messageId: 'existing',
      instanceId: 'existing-id',
    } as GistMessage);
    const message: GistMessage = { messageId: 'msg-1' };
    const result = embedMessage(message, 'taken-element');

    expect(result).toBeNull();
    expect(mockGist.currentMessages).toHaveLength(0);
  });

  it('hideMessage calls messageDismissed and resets state', async () => {
    const { hideOverlayComponent } = await import('./message-component-manager');
    const { removeMessageByInstanceId } = await import('../utilities/message-utils');

    const message: GistMessage = {
      messageId: 'msg-1',
      instanceId: 'inst-1',
      overlay: true,
    };
    mockGist.currentMessages = [message];
    mockGist.overlayInstanceId = 'inst-1';

    await hideMessage(message);

    expect(mockGist.messageDismissed).toHaveBeenCalledWith(message, 'dismissed');
    expect(hideOverlayComponent).toHaveBeenCalled();
    expect(removeMessageByInstanceId).toHaveBeenCalledWith('inst-1');
    expect(mockGist.overlayInstanceId).toBeNull();
  });

  describe('handleGistEvents preview bar integration', () => {
    async function setupAndDispatchRouteLoaded(message: GistMessage, isPreviewSession: boolean) {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      const { updatePreviewBarMessage } = await import('./preview-bar-manager');

      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);
      mockGist.config.isPreviewSession = isPreviewSession;

      await showMessage(message);

      const event = new MessageEvent('message', {
        data: {
          gist: {
            method: 'routeLoaded',
            instanceId: message.instanceId,
            parameters: { route: '/step-1' },
          },
        },
        origin: 'https://renderer.test',
      });
      window.dispatchEvent(event);
      await vi.dynamicImportSettled();

      return { updatePreviewBarMessage };
    }

    it('calls updatePreviewBarMessage when isPreviewSession and livePreview are both true', async () => {
      const message: GistMessage = {
        messageId: 'msg-1',
        firstLoad: true,
        properties: { gist: { livePreview: true } },
      };

      const { updatePreviewBarMessage } = await setupAndDispatchRouteLoaded(message, true);

      expect(updatePreviewBarMessage).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: 'msg-1' })
      );
    });

    it('does not call updatePreviewBarMessage when livePreview is missing', async () => {
      const message: GistMessage = {
        messageId: 'msg-1',
        firstLoad: true,
        properties: { gist: {} },
      };

      const { updatePreviewBarMessage } = await setupAndDispatchRouteLoaded(message, true);

      expect(updatePreviewBarMessage).not.toHaveBeenCalled();
    });

    it('does not call updatePreviewBarMessage when isPreviewSession is false', async () => {
      const message: GistMessage = {
        messageId: 'msg-1',
        firstLoad: true,
        properties: { gist: { livePreview: true } },
      };

      const { updatePreviewBarMessage } = await setupAndDispatchRouteLoaded(message, false);

      expect(updatePreviewBarMessage).not.toHaveBeenCalled();
    });

    it('calls updatePreviewBarStep on changeMessageStep when isPreviewSession and livePreview', async () => {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      const { updatePreviewBarStep } = await import('./preview-bar-manager');

      const message: GistMessage = {
        messageId: 'msg-1',
        properties: { gist: { livePreview: true } },
      };
      mockGist.config.isPreviewSession = true;

      await showMessage(message);
      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

      const event = new MessageEvent('message', {
        data: {
          gist: {
            method: 'changeMessageStep',
            instanceId: message.instanceId,
            parameters: { messageStepName: 'step-2', displaySettings: undefined },
          },
        },
        origin: 'https://renderer.test',
      });
      window.dispatchEvent(event);
      await vi.dynamicImportSettled();

      expect(updatePreviewBarStep).toHaveBeenCalledWith('step-2', undefined);
    });

    it('does not call updatePreviewBarStep when livePreview is missing', async () => {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      const { updatePreviewBarStep } = await import('./preview-bar-manager');

      const message: GistMessage = {
        messageId: 'msg-1',
        properties: { gist: {} },
      };
      mockGist.config.isPreviewSession = true;

      await showMessage(message);
      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

      const event = new MessageEvent('message', {
        data: {
          gist: {
            method: 'changeMessageStep',
            instanceId: message.instanceId,
            parameters: { messageStepName: 'step-2', displaySettings: undefined },
          },
        },
        origin: 'https://renderer.test',
      });
      window.dispatchEvent(event);
      await vi.dynamicImportSettled();

      expect(updatePreviewBarStep).not.toHaveBeenCalled();
    });
  });

  describe('handleGistEvents stepChangeRequested (INAPP-14575)', () => {
    let originalLocation: Location;

    beforeEach(() => {
      originalLocation = window.location;
      Object.defineProperty(window, 'location', {
        value: {
          href: 'https://app.example.com/start',
          toString: () => 'https://app.example.com/start',
        },
        writable: true,
        configurable: true,
      });
    });

    afterEach(() => {
      Object.defineProperty(window, 'location', {
        value: originalLocation,
        writable: true,
        configurable: true,
      });
    });

    async function setupMessage(
      persistent: boolean,
      gistProperties: Record<string, unknown> = {}
    ): Promise<GistMessage> {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      const { resolveMessageProperties } = await import('./gist-properties-manager');

      vi.mocked(resolveMessageProperties).mockReturnValue({
        isInlineElement: false,
        elementId: '',
        hasRouteRule: false,
        routeRule: '',
        position: '',
        hasPosition: false,
        tooltipPosition: '',
        hasTooltipPosition: false,
        tooltipArrowColor: '#fff',
        shouldScale: false,
        campaignId: null,
        messageWidth: 414,
        overlayColor: '#00000033',
        persistent,
        exitClick: false,
        hasCustomWidth: false,
        isEmbed: false,
        embedFrequency: 'always' as const,
        embedLogView: false,
      });

      const message: GistMessage = {
        messageId: 'tour-msg',
        queueId: 'q-tour',
        properties: { gist: gistProperties },
      };
      await showMessage(message);
      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);
      return message;
    }

    function dispatchStepChangeRequested(
      instanceId: string | undefined,
      messageStepName: string,
      displaySettings: Record<string, unknown>
    ) {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            gist: {
              method: 'stepChangeRequested',
              instanceId,
              parameters: { messageStepName, displaySettings, name: 'next', requestId: 7 },
            },
          },
          origin: 'https://renderer.test',
        })
      );
    }

    it('saves the step then navigates when it belongs to another page', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const message = await setupMessage(true);

      let resolveSave: () => void = () => {};
      vi.mocked(saveMessageState).mockReturnValue(
        new Promise<void>((resolve) => {
          resolveSave = resolve;
        })
      );

      const displaySettings = { displayType: 'tooltip', pageUrl: '/settings' };
      dispatchStepChangeRequested(message.instanceId, 'step-2', displaySettings);

      await vi.waitFor(() => {
        expect(saveMessageState).toHaveBeenCalledWith('q-tour', 'step-2', displaySettings);
      });
      // Still on the original page: navigation must wait for the save.
      expect(window.location.href).toBe('https://app.example.com/start');
      // Analytics parity with plain openUrl buttons.
      expect(mockGist.messageAction).toHaveBeenCalledWith(
        message,
        'gist://loadPage?url=/settings',
        'next'
      );

      resolveSave();
      await vi.waitFor(() => {
        expect(window.location.href).toBe('/settings');
      });
    });

    it('instructs the renderer to show the step when it belongs to this page', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const { sendShowStepToIframe } = await import('./message-component-manager');
      const message = await setupMessage(true);

      dispatchStepChangeRequested(message.instanceId, 'step-2', {
        displayType: 'modal',
        pageUrl: 'https://staging.example.com/start?x=1',
      });

      await vi.waitFor(() => {
        // The reply echoes the renderer's requestId so only the outstanding
        // request may toggle.
        expect(sendShowStepToIframe).toHaveBeenCalledWith(message, 'step-2', 7);
      });
      expect(window.location.href).toBe('https://app.example.com/start');
      expect(saveMessageState).not.toHaveBeenCalled();
    });

    it('carries the preview session across a cross-page hop', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      mockGist.config.isPreviewSession = true;
      const message = await setupMessage(true, { livePreview: true });

      // displayType reflects the renderer's live per-step state at tap time,
      // so in-preview edits (display type, targets) ride along.
      const displaySettings = { displayType: 'tooltip', pageUrl: '/settings' };
      dispatchStepChangeRequested(message.instanceId, 'step-2', displaySettings);

      await vi.waitFor(() => {
        expect(window.location.href).not.toBe('https://app.example.com/start');
      });

      const destination = new URL(window.location.href);
      expect(destination.pathname).toBe('/settings');
      expect(destination.searchParams.get('cioPreviewId')).toBe('preview-token-123');
      expect(JSON.parse(atob(destination.searchParams.get('cioPreviewSettings') ?? ''))).toEqual({
        stepName: 'step-2',
        displayType: 'tooltip',
      });
      // The hop still rehearses the production path: state saved before leaving.
      expect(saveMessageState).toHaveBeenCalledWith('q-tour', 'step-2', displaySettings);
    });

    it('flushes pending preview settings before navigating so edits are not lost', async () => {
      const { flushPreviewDisplaySettings } = await import('./preview-bar-manager');
      let flushedBeforeNavigation = false;
      vi.mocked(flushPreviewDisplaySettings).mockImplementation(() => {
        flushedBeforeNavigation = window.location.href === 'https://app.example.com/start';
        return Promise.resolve();
      });
      mockGist.config.isPreviewSession = true;
      const message = await setupMessage(true, { livePreview: true });

      dispatchStepChangeRequested(message.instanceId, 'step-2', {
        displayType: 'modal',
        pageUrl: '/settings',
      });

      await vi.waitFor(() => {
        expect(window.location.href).not.toBe('https://app.example.com/start');
      });
      expect(flushPreviewDisplaySettings).toHaveBeenCalled();
      // The flush ran while still on the original page — i.e. before the hop.
      expect(flushedBeforeNavigation).toBe(true);
    });

    it('navigates without saving when the message is not persistent', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const message = await setupMessage(false);

      dispatchStepChangeRequested(message.instanceId, 'step-2', {
        displayType: 'modal',
        pageUrl: '/pricing',
      });

      await vi.waitFor(() => {
        expect(window.location.href).toBe('/pricing');
      });
      expect(saveMessageState).not.toHaveBeenCalled();
    });

    it('resolves a bare-relative page-url against the current location', async () => {
      // Defensive: parcel's authoring regex forbids bare-relative page-urls,
      // but if one reaches the runtime it must resolve the same way the
      // restore-side gate (matchesPageUrl) does — new URL(url, base) — not the
      // old string concat that produced a malformed, unmatchable path.
      const message = await setupMessage(true);

      dispatchStepChangeRequested(message.instanceId, 'step-2', {
        displayType: 'modal',
        pageUrl: 'pricing',
      });

      await vi.waitFor(() => {
        expect(window.location.href).toBe('https://app.example.com/pricing');
      });
    });

    it('does not carry the preview session token to a cross-origin destination', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      mockGist.config.isPreviewSession = true;
      const message = await setupMessage(true, { livePreview: true });

      const displaySettings = {
        displayType: 'tooltip',
        pageUrl: 'https://third-party.example.com/settings',
      };
      dispatchStepChangeRequested(message.instanceId, 'step-2', displaySettings);

      await vi.waitFor(() => {
        expect(window.location.href).toBe('https://third-party.example.com/settings');
      });
      // The preview credential must never ride along to a third-party host.
      const destination = new URL(window.location.href);
      expect(destination.searchParams.has('cioPreviewId')).toBe(false);
      expect(destination.searchParams.has('cioPreviewSettings')).toBe(false);
      // State is still saved before leaving so the tour resumes server-side.
      expect(saveMessageState).toHaveBeenCalledWith('q-tour', 'step-2', displaySettings);
    });

    it('logs and keeps the current step visible when no messageStepName is provided', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const { sendShowStepToIframe } = await import('./message-component-manager');
      const message = await setupMessage(true);

      dispatchStepChangeRequested(message.instanceId, '', {
        displayType: 'modal',
        pageUrl: '/settings',
      });

      await vi.dynamicImportSettled();
      // Missing step name must not strand the tour: no navigation, no renderer
      // toggle, no error — the current step simply stays visible.
      expect(window.location.href).toBe('https://app.example.com/start');
      expect(sendShowStepToIframe).not.toHaveBeenCalled();
      expect(saveMessageState).not.toHaveBeenCalled();
      expect(mockGist.messageError).not.toHaveBeenCalled();
    });

    it('degrades a javascript: step page-url to a local step change', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const { sendShowStepToIframe } = await import('./message-component-manager');
      const message = await setupMessage(true);

      dispatchStepChangeRequested(message.instanceId, 'step-2', {
        displayType: 'modal',
        // matchesPageUrl sees pathname "alert(1)" ≠ current, but the target is
        // not http(s)-navigable (would execute in the host page via the
        // location.href sink) — the tap must degrade to a local toggle with no
        // phantom loadPage analytics and no poisoned saved state.
        pageUrl: 'javascript:alert(1)',
      });

      await vi.waitFor(() => {
        expect(sendShowStepToIframe).toHaveBeenCalledWith(message, 'step-2', 7);
      });
      expect(window.location.href).toBe('https://app.example.com/start');
      expect(saveMessageState).not.toHaveBeenCalled();
      expect(mockGist.messageAction).not.toHaveBeenCalled();
    });

    it('navigates even when saving the step state fails', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const message = await setupMessage(true);
      vi.mocked(saveMessageState).mockRejectedValue(new Error('quota exceeded'));

      dispatchStepChangeRequested(message.instanceId, 'step-2', {
        displayType: 'modal',
        pageUrl: '/settings',
      });

      // A failed save must not swallow the navigation — losing resume state
      // beats a dead tap.
      await vi.waitFor(() => {
        expect(window.location.href).toBe('/settings');
      });
    });

    it('refuses to navigate a loadPage tap to a javascript: url', async () => {
      const message = await setupMessage(false);

      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            gist: {
              method: 'tap',
              instanceId: message.instanceId,
              parameters: { action: 'gist://loadPage?url=javascript:alert(1)', name: 'cta' },
            },
          },
          origin: 'https://renderer.test',
        })
      );

      await vi.waitFor(() => {
        expect(mockGist.messageAction).toHaveBeenCalled();
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(window.location.href).toBe('https://app.example.com/start');
    });

    it('keeps plain loadPage taps as pure navigation with raw url parsing', async () => {
      const { saveMessageState } = await import('./message-user-queue-manager');
      const message = await setupMessage(true);

      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            gist: {
              method: 'tap',
              instanceId: message.instanceId,
              parameters: {
                action: 'gist://loadPage?url=https://other.example.com/a?b=1&c=2',
                name: 'cta',
              },
            },
          },
          origin: 'https://renderer.test',
        })
      );

      await vi.waitFor(() => {
        // Everything after ?url= is the redirect target, byte for byte.
        expect(window.location.href).toBe('https://other.example.com/a?b=1&c=2');
      });
      expect(saveMessageState).not.toHaveBeenCalled();
    });
  });

  describe('handleGistEvents gist://snooze', () => {
    async function setupTapMessage(persistent: boolean): Promise<GistMessage> {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      const { resolveMessageProperties } = await import('./gist-properties-manager');

      vi.mocked(resolveMessageProperties).mockReturnValue({
        isInlineElement: false,
        elementId: '',
        hasRouteRule: false,
        routeRule: '',
        position: '',
        hasPosition: false,
        tooltipPosition: '',
        hasTooltipPosition: false,
        tooltipArrowColor: '#fff',
        shouldScale: false,
        campaignId: null,
        messageWidth: 414,
        overlayColor: '#00000033',
        persistent,
        exitClick: false,
        hasCustomWidth: false,
        isEmbed: false,
        embedFrequency: 'always' as const,
        embedLogView: false,
      });

      const message: GistMessage = {
        messageId: 'tour-msg',
        queueId: 'q-tour',
        properties: { gist: {} },
      };
      await showMessage(message);
      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);
      return message;
    }

    function dispatchTap(instanceId: string | undefined, action: string) {
      window.dispatchEvent(
        new MessageEvent('message', {
          data: {
            gist: {
              method: 'tap',
              instanceId,
              parameters: { action, name: 'snooze-button' },
            },
          },
          origin: 'https://renderer.test',
        })
      );
    }

    it('snoozes a persistent message without logging its view', async () => {
      const { setMessageSnoozed, clearMessageState, markUserQueueMessageAsSeen } =
        await import('./message-user-queue-manager');
      const { logUserMessageView } = await import('../services/log-service');
      const { checkMessageQueue } = await import('./queue-manager');
      const message = await setupTapMessage(true);
      const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      dispatchTap(message.instanceId, 'gist://snooze?showIn=30');

      // checkMessageQueue is the last step of the snooze branch, so waiting on
      // it guarantees the whole tap handler has run.
      await vi.waitFor(() => {
        expect(checkMessageQueue).toHaveBeenCalled();
      });
      expect(setMessageSnoozed).toHaveBeenCalledWith('q-tour', 30);
      expect(mockGist.messageDismissed).toHaveBeenCalledWith(message, 'snoozed');
      // The view log is what stops the server re-delivering the message, and
      // the saved step state is what lets the tour resume — both must survive.
      expect(logUserMessageView).not.toHaveBeenCalled();
      expect(markUserQueueMessageAsSeen).not.toHaveBeenCalled();
      expect(clearMessageState).not.toHaveBeenCalled();
      const wakeups = timeoutSpy.mock.calls.filter(([, delay]) => delay === 30 * 60 * 1000);
      expect(wakeups).toHaveLength(1);
      timeoutSpy.mockRestore();
    });

    it('defaults to 60 minutes when showIn is missing or invalid', async () => {
      const { setMessageSnoozed } = await import('./message-user-queue-manager');
      const message = await setupTapMessage(true);

      dispatchTap(message.instanceId, 'gist://snooze');
      await vi.waitFor(() => {
        expect(setMessageSnoozed).toHaveBeenCalledTimes(1);
      });
      expect(setMessageSnoozed).toHaveBeenLastCalledWith('q-tour', 60);

      dispatchTap(message.instanceId, 'gist://snooze?showIn=abc');
      await vi.waitFor(() => {
        expect(setMessageSnoozed).toHaveBeenCalledTimes(2);
      });
      expect(setMessageSnoozed).toHaveBeenLastCalledWith('q-tour', 60);

      dispatchTap(message.instanceId, 'gist://snooze?showIn=-5');
      await vi.waitFor(() => {
        expect(setMessageSnoozed).toHaveBeenCalledTimes(3);
      });
      expect(setMessageSnoozed).toHaveBeenLastCalledWith('q-tour', 60);
    });

    it('does not arm a wakeup timer beyond the setTimeout int32 range', async () => {
      const { setMessageSnoozed } = await import('./message-user-queue-manager');
      const message = await setupTapMessage(true);
      const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');

      dispatchTap(message.instanceId, 'gist://snooze?showIn=99999999');

      await vi.waitFor(() => {
        expect(setMessageSnoozed).toHaveBeenCalledWith('q-tour', 99999999);
      });
      const oversized = timeoutSpy.mock.calls.filter(
        ([, delay]) => typeof delay === 'number' && delay > 2 ** 31 - 1
      );
      expect(oversized).toHaveLength(0);
      timeoutSpy.mockRestore();
    });

    it('closes a non-persistent message instead of snoozing it', async () => {
      const { setMessageSnoozed } = await import('./message-user-queue-manager');
      const { checkMessageQueue } = await import('./queue-manager');
      const message = await setupTapMessage(false);

      dispatchTap(message.instanceId, 'gist://snooze?showIn=30');

      await vi.waitFor(() => {
        expect(checkMessageQueue).toHaveBeenCalled();
      });
      expect(mockGist.messageDismissed).toHaveBeenCalledWith(message, 'snoozed');
      expect(setMessageSnoozed).not.toHaveBeenCalled();
    });

    it('marks a non-persistent broadcast as dismissed, matching gist://close', async () => {
      const { setMessageSnoozed } = await import('./message-user-queue-manager');
      const { isMessageBroadcast, markBroadcastAsDismissed } =
        await import('./message-broadcast-manager');
      vi.mocked(isMessageBroadcast).mockReturnValue(true);
      const message = await setupTapMessage(false);

      dispatchTap(message.instanceId, 'gist://snooze?showIn=15');

      await vi.waitFor(() => {
        expect(markBroadcastAsDismissed).toHaveBeenCalledWith('q-tour');
      });
      expect(setMessageSnoozed).not.toHaveBeenCalled();
      vi.mocked(isMessageBroadcast).mockReturnValue(false);
    });
  });

  describe('tooltip flow', () => {
    function addTargetElement(selector: string): HTMLElement {
      const id = selector.replace(/^#/, '');
      const el = document.createElement('div');
      el.id = id;
      document.body.appendChild(el);
      return el;
    }

    function tooltipProperties(elementId: string, tooltipPosition = 'bottom') {
      return {
        isInlineElement: false,
        elementId,
        hasRouteRule: false,
        routeRule: '',
        position: '',
        hasPosition: false,
        tooltipPosition,
        hasTooltipPosition: true,
        tooltipArrowColor: '#fff',
        shouldScale: false,
        campaignId: null,
        messageWidth: 280,
        overlayColor: '#00000033',
        persistent: false,
        exitClick: false,
        hasCustomWidth: false,
        isEmbed: false,
        embedFrequency: 'always' as const,
        embedLogView: false,
      };
    }

    beforeEach(async () => {
      document.body.innerHTML = '';
      const { isQueueIdAlreadyShowing, getCurrentDisplayType } =
        await import('../utilities/message-utils');
      vi.mocked(isQueueIdAlreadyShowing).mockReturnValue(false);
      vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
    });

    it('routes to tooltip flow when message has tooltipPosition', async () => {
      const { loadTooltipComponent } = await import('./message-component-manager');
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));

      addTargetElement('#target-btn');

      const message: GistMessage = {
        messageId: 'tooltip-1',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '#target-btn', tooltipPosition: 'bottom' } },
      };

      const result = await showMessage(message);

      expect(result).toBe(message);
      expect(message.instanceId).toBe('mock-uuid');
      expect(message.overlay).toBe(false);
      expect(message.shouldScale).toBe(false);
      expect(message.shouldResizeHeight).toBe(false);
      expect(mockGist.currentMessages).toContain(message);
      expect(mockGist.overlayInstanceId).toBeNull();
      expect(loadTooltipComponent).toHaveBeenCalled();
    });

    it('detects tooltip from properties when not set on message directly', async () => {
      const { loadTooltipComponent } = await import('./message-component-manager');
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));

      addTargetElement('#target-btn');

      const message: GistMessage = {
        messageId: 'tooltip-2',
        properties: { gist: { elementId: '#target-btn', tooltipPosition: 'top' } },
      };

      const result = await showMessage(message);

      expect(result).toBe(message);
      expect(message.tooltipPosition).toBe('bottom');
      expect(loadTooltipComponent).toHaveBeenCalled();
    });

    it('copies elementId from properties when not on message', async () => {
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));

      addTargetElement('#target-btn');

      const message: GistMessage = {
        messageId: 'tooltip-3',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '#target-btn', tooltipPosition: 'bottom' } },
      };

      await showMessage(message);

      expect(message.elementId).toBe('#target-btn');
    });

    it('returns null and emits error when no target selector', async () => {
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties(''));

      const message: GistMessage = {
        messageId: 'tooltip-4',
        tooltipPosition: 'bottom',
      };

      const result = await showMessage(message);

      expect(result).toBeNull();
      expect(mockGist.messageError).toHaveBeenCalledWith(message);
      expect(mockGist.currentMessages).toHaveLength(0);
    });

    it('returns null and emits error when target element not in DOM', async () => {
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#nonexistent'));

      const message: GistMessage = {
        messageId: 'tooltip-5',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '#nonexistent', tooltipPosition: 'bottom' } },
      };

      const result = await showMessage(message);

      expect(result).toBeNull();
      expect(mockGist.messageError).toHaveBeenCalledWith(message);
    });

    it('loads message for preview bar when target not found in live preview', async () => {
      const { loadTooltipComponent } = await import('./message-component-manager');
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#nonexistent'));

      mockGist.config.isPreviewSession = true;

      const message: GistMessage = {
        messageId: 'tooltip-preview',
        tooltipPosition: 'bottom',
        properties: {
          gist: { elementId: '#nonexistent', tooltipPosition: 'bottom', livePreview: true },
        },
      };

      const result = await showMessage(message);

      expect(result).toBe(message);
      expect(loadTooltipComponent).toHaveBeenCalled();
      expect(mockGist.messageError).not.toHaveBeenCalled();
      expect(mockGist.currentMessages).toContain(message);
    });

    it('loads message for preview bar when the tooltip target is not set yet in live preview', async () => {
      const { loadTooltipComponent } = await import('./message-component-manager');
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties(''));

      mockGist.config.isPreviewSession = true;

      const message: GistMessage = {
        messageId: 'tooltip-preview-empty',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '', tooltipPosition: 'bottom', livePreview: true } },
      };

      const result = await showMessage(message);

      expect(result).toBe(message);
      expect(loadTooltipComponent).toHaveBeenCalled();
      expect(mockGist.messageError).not.toHaveBeenCalled();
      expect(mockGist.currentMessages).toContain(message);
    });

    it('returns null and emits error for invalid selector instead of throwing', async () => {
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('[invalid!'));

      const message: GistMessage = {
        messageId: 'tooltip-invalid',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '[invalid!', tooltipPosition: 'bottom' } },
      };

      const result = await showMessage(message);

      expect(result).toBeNull();
      expect(mockGist.messageError).toHaveBeenCalledWith(message);
    });

    it('allows tooltip when an overlay is already active', async () => {
      const { loadTooltipComponent } = await import('./message-component-manager');
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));

      addTargetElement('#target-btn');
      mockGist.overlayInstanceId = 'existing-overlay';

      const message: GistMessage = {
        messageId: 'tooltip-6',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '#target-btn', tooltipPosition: 'bottom' } },
      };

      const result = await showMessage(message);

      expect(result).toBe(message);
      expect(loadTooltipComponent).toHaveBeenCalled();
      expect(mockGist.overlayInstanceId).toBe('existing-overlay');
    });

    it('dismisses existing tooltip on same target before showing new one', async () => {
      const { hideTooltipComponent } = await import('./message-component-manager');
      const { removeMessageByInstanceId } = await import('../utilities/message-utils');
      const { resolveMessageProperties } = await import('./gist-properties-manager');

      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));
      addTargetElement('#target-btn');

      const existing: GistMessage = {
        messageId: 'tooltip-old',
        instanceId: 'old-inst',
        tooltipPosition: 'top',
        elementId: '#target-btn',
      };
      mockGist.currentMessages = [existing];

      const message: GistMessage = {
        messageId: 'tooltip-new',
        tooltipPosition: 'bottom',
        properties: { gist: { elementId: '#target-btn', tooltipPosition: 'bottom' } },
      };

      await showMessage(message);

      expect(mockGist.messageDismissed).toHaveBeenCalledWith(existing, 'displaced');
      expect(hideTooltipComponent).toHaveBeenCalledWith(existing);
      expect(removeMessageByInstanceId).toHaveBeenCalledWith('old-inst');
    });

    it('allows multiple tooltips on different targets simultaneously', async () => {
      const { loadTooltipComponent } = await import('./message-component-manager');
      const { resolveMessageProperties } = await import('./gist-properties-manager');

      addTargetElement('#target-a');
      addTargetElement('#target-b');

      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-a'));
      const msg1: GistMessage = {
        messageId: 'tooltip-a',
        tooltipPosition: 'bottom',
        elementId: '#target-a',
        properties: { gist: { elementId: '#target-a', tooltipPosition: 'bottom' } },
      };
      await showMessage(msg1);

      vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-b'));
      const msg2: GistMessage = {
        messageId: 'tooltip-b',
        tooltipPosition: 'top',
        elementId: '#target-b',
        properties: { gist: { elementId: '#target-b', tooltipPosition: 'top' } },
      };
      await showMessage(msg2);

      expect(loadTooltipComponent).toHaveBeenCalledTimes(2);
      expect(mockGist.currentMessages).toHaveLength(2);
    });

    it('hideMessage calls resetTooltipState for tooltip messages', async () => {
      const { getCurrentDisplayType, removeMessageByInstanceId } =
        await import('../utilities/message-utils');
      const { hideTooltipComponent } = await import('./message-component-manager');
      vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');

      const message: GistMessage = {
        messageId: 'tooltip-7',
        instanceId: 'inst-tooltip',
        tooltipPosition: 'bottom',
      };
      mockGist.currentMessages = [message];

      await hideMessage(message);

      expect(mockGist.messageDismissed).toHaveBeenCalledWith(message, 'dismissed');
      expect(hideTooltipComponent).toHaveBeenCalledWith(message);
      expect(removeMessageByInstanceId).toHaveBeenCalledWith('inst-tooltip');
    });

    describe('handleGistEvents tooltip integration', () => {
      async function setupTooltipAndDispatch(
        method: string,
        parameters: Record<string, unknown> = {}
      ) {
        const { fetchMessageByInstanceId, getCurrentDisplayType } =
          await import('../utilities/message-utils');
        const { resolveMessageProperties } = await import('./gist-properties-manager');
        const mocks = await import('./message-component-manager');

        vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));
        addTargetElement('#target-btn');

        const message: GistMessage = {
          messageId: 'tooltip-evt',
          tooltipPosition: 'bottom',
          elementId: '#target-btn',
          firstLoad: true,
          properties: { gist: { elementId: '#target-btn', tooltipPosition: 'bottom' } },
        };

        vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
        await showMessage(message);
        vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

        const event = new MessageEvent('message', {
          data: {
            gist: {
              method,
              instanceId: message.instanceId,
              parameters: { route: '/step-1', ...parameters },
            },
          },
          origin: 'https://renderer.test',
        });
        window.dispatchEvent(event);
        await vi.dynamicImportSettled();

        return { message, mocks };
      }

      it('calls showTooltipComponent on routeLoaded for tooltip messages', async () => {
        const { mocks } = await setupTooltipAndDispatch('routeLoaded');
        expect(mocks.showTooltipComponent).toHaveBeenCalled();
        expect(mocks.showOverlayComponent).not.toHaveBeenCalled();
      });

      it('applies the visible step appearance on routeLoaded', async () => {
        const displaySettings = { displayType: 'tooltip', tooltipShadow: '0 2px 4px black' };
        const { message, mocks } = await setupTooltipAndDispatch('routeLoaded', {
          displaySettings,
        });
        expect(mocks.applyTooltipAppearance).toHaveBeenCalledWith(message, displaySettings);
      });

      it('applies the new step appearance on changeMessageStep without reloading', async () => {
        const displaySettings = { displayType: 'tooltip', tooltipArrowColorDark: '#111111' };
        const { message, mocks } = await setupTooltipAndDispatch('changeMessageStep', {
          messageStepName: 'step-2',
          displaySettings,
        });
        await vi.waitFor(() => {
          expect(mocks.applyTooltipAppearance).toHaveBeenCalledWith(message, displaySettings);
        });
      });

      it('emits messageShown on first tooltip routeLoaded', async () => {
        await setupTooltipAndDispatch('routeLoaded');
        expect(mockGist.messageShown).toHaveBeenCalled();
      });

      it('does not emit messageShown when showTooltipComponent returns false', async () => {
        const { fetchMessageByInstanceId, getCurrentDisplayType } =
          await import('../utilities/message-utils');
        const { resolveMessageProperties } = await import('./gist-properties-manager');
        const mocks = await import('./message-component-manager');

        vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#target-btn'));
        vi.mocked(mocks.showTooltipComponent).mockResolvedValue(false);
        addTargetElement('#target-btn');

        const message: GistMessage = {
          messageId: 'tooltip-no-fit',
          tooltipPosition: 'bottom',
          elementId: '#target-btn',
          firstLoad: true,
          properties: { gist: { elementId: '#target-btn', tooltipPosition: 'bottom' } },
        };

        vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
        await showMessage(message);
        vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

        const event = new MessageEvent('message', {
          data: {
            gist: {
              method: 'routeLoaded',
              instanceId: message.instanceId,
              parameters: { route: '/step-1' },
            },
          },
          origin: 'https://renderer.test',
        });
        window.dispatchEvent(event);
        await vi.dynamicImportSettled();

        expect(mocks.showTooltipComponent).toHaveBeenCalled();
        expect(mockGist.messageShown).not.toHaveBeenCalled();
        expect(mockGist.messageError).toHaveBeenCalledWith(message);
        expect(mocks.hideTooltipComponent).toHaveBeenCalledWith(message);
        expect(message.firstLoad).toBe(false);
      });

      it('calls resizeTooltipComponent on sizeChanged for tooltip messages', async () => {
        const { mocks } = await setupTooltipAndDispatch('sizeChanged', {
          width: 280,
          height: 150,
        });
        expect(mocks.resizeTooltipComponent).toHaveBeenCalled();
        expect(mocks.resizeComponent).not.toHaveBeenCalled();
      });

      it('calls resetTooltipState on error for tooltip messages', async () => {
        const { mocks } = await setupTooltipAndDispatch('error');
        expect(mockGist.messageError).toHaveBeenCalled();
        expect(mocks.hideTooltipComponent).toHaveBeenCalled();
      });

      it('resets tooltip on routeLoaded when target element is gone', async () => {
        const { fetchMessageByInstanceId, getCurrentDisplayType } =
          await import('../utilities/message-utils');
        const { resolveMessageProperties } = await import('./gist-properties-manager');
        vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#vanishing'));

        const target = addTargetElement('#vanishing');

        const message: GistMessage = {
          messageId: 'tooltip-vanish',
          tooltipPosition: 'bottom',
          elementId: '#vanishing',
          firstLoad: true,
          properties: { gist: { elementId: '#vanishing', tooltipPosition: 'bottom' } },
        };

        vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
        await showMessage(message);
        vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

        target.remove();

        const event = new MessageEvent('message', {
          data: {
            gist: {
              method: 'routeLoaded',
              instanceId: message.instanceId,
              parameters: { route: '/step-1' },
            },
          },
          origin: 'https://renderer.test',
        });
        window.dispatchEvent(event);
        await vi.dynamicImportSettled();

        expect(mockGist.messageError).toHaveBeenCalledWith(message);
        expect(message.firstLoad).toBe(false);
      });

      it('keeps message alive in live preview when tooltip target is gone on routeLoaded', async () => {
        const { fetchMessageByInstanceId, getCurrentDisplayType } =
          await import('../utilities/message-utils');
        const { resolveMessageProperties } = await import('./gist-properties-manager');
        const { updatePreviewBarMessage } = await import('./preview-bar-manager');
        const mocks = await import('./message-component-manager');

        vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#missing-target'));

        mockGist.config.isPreviewSession = true;

        const message: GistMessage = {
          messageId: 'tooltip-preview-route',
          tooltipPosition: 'bottom',
          elementId: '#missing-target',
          firstLoad: true,
          properties: {
            gist: {
              elementId: '#missing-target',
              tooltipPosition: 'bottom',
              livePreview: true,
            },
          },
        };

        vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
        await showMessage(message);
        vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

        const event = new MessageEvent('message', {
          data: {
            gist: {
              method: 'routeLoaded',
              instanceId: message.instanceId,
              parameters: { route: '/step-1' },
            },
          },
          origin: 'https://renderer.test',
        });
        window.dispatchEvent(event);
        await vi.dynamicImportSettled();

        expect(updatePreviewBarMessage).toHaveBeenCalledWith(
          expect.objectContaining({ messageId: 'tooltip-preview-route' })
        );
        expect(mockGist.messageError).not.toHaveBeenCalled();
        expect(mocks.hideTooltipComponent).not.toHaveBeenCalled();
        expect(mocks.showTooltipComponent).not.toHaveBeenCalled();
        expect(mockGist.currentMessages).toContain(message);
      });

      describe('live preview tooltip whose target renders late', () => {
        async function loadPreviewTooltipWithMissingTarget() {
          const { fetchMessageByInstanceId, getCurrentDisplayType } =
            await import('../utilities/message-utils');
          const { resolveMessageProperties } = await import('./gist-properties-manager');
          const mocks = await import('./message-component-manager');

          vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#late-target'));

          mockGist.config.isPreviewSession = true;

          const message: GistMessage = {
            messageId: 'tooltip-preview-late-target',
            tooltipPosition: 'bottom',
            elementId: '#late-target',
            firstLoad: true,
            properties: {
              gist: {
                elementId: '#late-target',
                tooltipPosition: 'bottom',
                livePreview: true,
              },
            },
          };

          vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
          await showMessage(message);
          vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

          async function dispatchRouteLoaded(): Promise<void> {
            window.dispatchEvent(
              new MessageEvent('message', {
                data: {
                  gist: {
                    method: 'routeLoaded',
                    instanceId: message.instanceId,
                    parameters: { route: '/step-1' },
                  },
                },
                origin: 'https://renderer.test',
              })
            );
            await vi.dynamicImportSettled();
          }

          return { message, mocks, dispatchRouteLoaded };
        }

        async function renderLateTarget(): Promise<void> {
          addTargetElement('#late-target');
          await new Promise((r) => setTimeout(r, 0));
        }

        it('shows the tooltip once its missing target renders', async () => {
          const { message, mocks, dispatchRouteLoaded } =
            await loadPreviewTooltipWithMissingTarget();

          await dispatchRouteLoaded();
          expect(mocks.showTooltipComponent).not.toHaveBeenCalled();

          await renderLateTarget();
          expect(mocks.showTooltipComponent).toHaveBeenCalledWith(message);
        });

        it('keeps waiting for the target for as long as the message stays loaded', async () => {
          vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
          try {
            const { message, mocks, dispatchRouteLoaded } =
              await loadPreviewTooltipWithMissingTarget();
            await dispatchRouteLoaded();

            await vi.advanceTimersByTimeAsync(25_000);
            expect(mocks.showTooltipComponent).not.toHaveBeenCalled();

            addTargetElement('#late-target');
            await vi.advanceTimersByTimeAsync(0);
            expect(mocks.showTooltipComponent).toHaveBeenCalledWith(message);
          } finally {
            vi.useRealTimers();
          }
        });

        it('places the tooltip once when the display changes while the target is still missing', async () => {
          const { message, mocks, dispatchRouteLoaded } =
            await loadPreviewTooltipWithMissingTarget();

          await dispatchRouteLoaded();
          message.isDisplayChange = true;
          await dispatchRouteLoaded();

          await renderLateTarget();
          expect(mocks.showTooltipComponent).toHaveBeenCalledTimes(1);
        });
      });

      it('gracefully handles invalid selector in routeLoaded instead of throwing', async () => {
        const { fetchMessageByInstanceId, getCurrentDisplayType } =
          await import('../utilities/message-utils');
        const { resolveMessageProperties } = await import('./gist-properties-manager');
        const mocks = await import('./message-component-manager');

        vi.mocked(resolveMessageProperties).mockReturnValue(tooltipProperties('#valid-target'));
        addTargetElement('#valid-target');

        const message: GistMessage = {
          messageId: 'tooltip-invalid-sel',
          tooltipPosition: 'bottom',
          elementId: '#valid-target',
          firstLoad: true,
          properties: { gist: { elementId: '#valid-target', tooltipPosition: 'bottom' } },
        };

        vi.mocked(getCurrentDisplayType).mockReturnValue('tooltip');
        await showMessage(message);
        vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

        message.firstLoad = true;
        message.properties = { gist: { elementId: '[invalid!', tooltipPosition: 'bottom' } };

        const event = new MessageEvent('message', {
          data: {
            gist: {
              method: 'routeLoaded',
              instanceId: message.instanceId,
              parameters: { route: '/step-1' },
            },
          },
          origin: 'https://renderer.test',
        });
        window.dispatchEvent(event);
        await vi.dynamicImportSettled();

        expect(mockGist.messageError).toHaveBeenCalledWith(message);
        expect(mocks.showTooltipComponent).not.toHaveBeenCalled();
        expect(message.firstLoad).toBe(false);
      });
    });
  });
  describe('embedded messages', () => {
    const embedProperties = {
      isInlineElement: true,
      elementId: '',
      hasRouteRule: false,
      routeRule: '',
      position: '',
      hasPosition: false,
      tooltipPosition: '',
      hasTooltipPosition: false,
      tooltipArrowColor: '#fff',
      shouldScale: false,
      campaignId: null,
      messageWidth: 414,
      overlayColor: '#00000033',
      persistent: false,
      exitClick: false,
      hasCustomWidth: false,
      isEmbed: true,
      embedFrequency: 'untilDismissed' as const,
      embedLogView: false,
    };

    // Return values set by earlier tests survive vi.clearAllMocks(), so the
    // message-lookup mocks are put back to their defaults here.
    beforeEach(async () => {
      const { fetchMessageByElementId, isQueueIdAlreadyShowing, getCurrentDisplayType } =
        await import('../utilities/message-utils');
      vi.mocked(fetchMessageByElementId).mockReturnValue(null);
      vi.mocked(isQueueIdAlreadyShowing).mockReturnValue(false);
      vi.mocked(getCurrentDisplayType).mockReturnValue('inline');
    });

    async function useEmbedProperties(overrides: Partial<typeof embedProperties> = {}) {
      const { resolveMessageProperties } = await import('./gist-properties-manager');
      vi.mocked(resolveMessageProperties).mockReturnValue({ ...embedProperties, ...overrides });
    }

    function makeEmbed(): GistMessage {
      return {
        messageId: 'gist-html-1',
        embedId: 'emb_1',
        properties: { gist: { encodedMessageHtml: 'H4sIAAAA' } },
      };
    }

    async function mountAndDispatch(
      message: GistMessage,
      method: string,
      parameters: Record<string, unknown>
    ) {
      const { fetchMessageByInstanceId } = await import('../utilities/message-utils');
      embedMessage(message, '#target');
      vi.mocked(fetchMessageByInstanceId).mockReturnValue(message);

      window.dispatchEvent(
        new MessageEvent('message', {
          data: { gist: { method, instanceId: message.instanceId, parameters } },
          origin: 'https://renderer.test',
        })
      );
      await vi.dynamicImportSettled();
    }

    it('renders an embed while the document is hidden', async () => {
      await useEmbedProperties();
      mockGist.isDocumentVisible = false;

      const result = embedMessage(makeEmbed(), '#target');

      expect(result).not.toBeNull();
    });

    it('still defers a queue-delivered message while the document is hidden', () => {
      mockGist.isDocumentVisible = false;

      const result = embedMessage({ messageId: 'msg-1', queueId: 'q-1' }, '#target');

      expect(result).toBeNull();
    });

    it('passes the embed flag to the renderer so capabilities can be withheld', async () => {
      await useEmbedProperties();
      const { loadEmbedComponent } = await import('./message-component-manager');

      embedMessage(makeEmbed(), '#target');

      expect(vi.mocked(loadEmbedComponent)).toHaveBeenCalledWith(
        '#target',
        expect.any(String),
        expect.anything(),
        expect.objectContaining({ isEmbed: true }),
        null
      );
    });

    it('records the view locally instead of logging it to the queue API', async () => {
      await useEmbedProperties();
      const { logMessageView } = await import('../services/log-service');
      const { recordEmbedShown } = await import('./embed-manager');

      const message = makeEmbed();
      await mountAndDispatch(message, 'routeLoaded', { route: '/' });

      expect(recordEmbedShown).toHaveBeenCalledWith(message);
      expect(logMessageView).not.toHaveBeenCalled();
      expect(mockGist.messageShown).toHaveBeenCalledWith(message);
    });

    it('logs the view when the embed asks for it', async () => {
      await useEmbedProperties({ embedLogView: true });
      const { logMessageView } = await import('../services/log-service');

      await mountAndDispatch(makeEmbed(), 'routeLoaded', { route: '/' });

      expect(logMessageView).toHaveBeenCalledWith('gist-html-1');
    });

    it('records the dismissal when the message is closed', async () => {
      await useEmbedProperties();
      const { recordEmbedDismissed } = await import('./embed-manager');

      const message = makeEmbed();
      await mountAndDispatch(message, 'tap', { action: 'gist://close', name: 'close' });

      expect(recordEmbedDismissed).toHaveBeenCalledWith(message);
    });

    it('records the dismissal when the host calls hideMessage directly', async () => {
      await useEmbedProperties();
      const { recordEmbedDismissed } = await import('./embed-manager');

      const message = makeEmbed();
      await hideMessage(message);

      expect(recordEmbedDismissed).toHaveBeenCalledWith(message);
    });

    it('records the dismissal on the system tap path', async () => {
      await useEmbedProperties();
      const { recordEmbedDismissed } = await import('./embed-manager');

      const message = makeEmbed();
      await mountAndDispatch(message, 'tap', {
        action: 'cio://deeplink',
        name: 'cta',
        system: true,
      });

      expect(recordEmbedDismissed).toHaveBeenCalledWith(message);
    });

    it('treats a snooze as a timed hide and never as a dismissal', async () => {
      await useEmbedProperties();
      const { snoozeEmbed, recordEmbedDismissed } = await import('./embed-manager');
      const { setMessageSnoozed } = await import('./message-user-queue-manager');

      const message = makeEmbed();
      await mountAndDispatch(message, 'tap', {
        action: 'gist://snooze?showIn=15',
        name: 'later',
      });

      expect(snoozeEmbed).toHaveBeenCalledWith(message, 15);
      expect(recordEmbedDismissed).not.toHaveBeenCalled();
      expect(setMessageSnoozed).not.toHaveBeenCalled();
    });

    it('releases the container claim on every teardown path', async () => {
      await useEmbedProperties();
      const { releaseEmbedClaim } = await import('./embed-manager');

      const message = makeEmbed();
      await resetMessage(message);

      expect(releaseEmbedClaim).toHaveBeenCalledWith(message);
    });

    it('releases the container claim when the renderer errors', async () => {
      await useEmbedProperties();
      const { releaseEmbedClaim } = await import('./embed-manager');

      // The error path tears the message down directly, without going through
      // resetMessage, so the claim has to be released by the teardown itself.
      const message = makeEmbed();
      await mountAndDispatch(message, 'routeError', {});

      expect(releaseEmbedClaim).toHaveBeenCalledWith(message);
    });

    it('never re-renders itself out of its container on a step change', async () => {
      await useEmbedProperties();
      const { hasDisplayChanged, applyDisplaySettings } =
        await import('../utilities/message-utils');
      vi.mocked(hasDisplayChanged).mockReturnValue(true);

      await mountAndDispatch(makeEmbed(), 'changeMessageStep', {
        messageStepName: 'step-2',
        displaySettings: { displayType: 'modal' },
      });

      expect(applyDisplaySettings).not.toHaveBeenCalled();
    });
  });
});
