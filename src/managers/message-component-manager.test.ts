import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  sendOptionsToIframe,
  showEmbedComponent,
  hideEmbedComponent,
  elementHasHeight,
  resizeComponent,
  showOverlayComponent,
  removeOverlayComponent,
  changeOverlayTitle,
  loadTooltipComponent,
  showTooltipComponent,
  hideTooltipComponent,
  clearAllTooltipHandles,
  applyTooltipAppearance,
  applyColorSchemeChange,
} from './message-component-manager';
import { log } from '../utilities/log';
import { resolveMessageProperties } from './gist-properties-manager';
import { positionTooltip, ensureTargetInView } from './tooltip-position-manager';
import { tooltipHTMLTemplate } from '../templates/tooltip';
import type { GistMessage } from '../types';

vi.mock('../utilities/log', () => ({ log: vi.fn() }));
const { mockGist } = vi.hoisted(() => {
  const mockGist: Record<string, unknown> = { dismissMessage: vi.fn(), config: undefined };
  return { mockGist };
});
vi.mock('../gist', () => ({
  default: mockGist,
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
vi.mock('../templates/embed', () => ({
  embedHTMLTemplate: vi.fn(
    (_id: string, _props: unknown, url: string) => `<iframe id="${_id}" src="${url}"></iframe>`
  ),
}));
vi.mock('../templates/message', () => ({
  messageHTMLTemplate: vi.fn(
    (_id: string, _props: unknown, url: string) =>
      `<div id="gist-embed-message"><div id="gist-overlay"><div class="gist-message"><iframe id="${_id}" src="${url}"></iframe></div></div></div>`
  ),
}));
vi.mock('../templates/tooltip', () => ({
  tooltipHTMLTemplate: vi.fn(
    (_id: string, _props: unknown, url: string, _wrapperId?: string) =>
      `<div class="gist-tooltip-outer"><div class="gist-tooltip-container"><iframe id="${_id}" class="gist-tooltip-frame" src="${url}"></iframe></div></div>`
  ),
}));
vi.mock('./page-component-manager', () => ({
  positions: ['x-gist-top', 'x-gist-bottom'],
}));
vi.mock('../utilities/message-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utilities/message-utils')>()),
  wideOverlayPositions: ['x-gist-top', 'x-gist-bottom'],
}));
vi.mock('./tooltip-position-manager', () => ({
  positionTooltip: vi.fn(),
  ensureTargetInView: vi.fn(() => Promise.resolve(true)),
}));

describe('message-component-manager', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.clearAllMocks();
    mockGist.config = undefined;
  });

  it('showEmbedComponent adds gist-visible class', () => {
    const div = document.createElement('div');
    div.id = 'test-embed';
    document.body.appendChild(div);

    showEmbedComponent('test-embed');

    expect(div.classList.contains('gist-visible')).toBe(true);
  });

  it('hideEmbedComponent removes gist-visible class and clears innerHTML', () => {
    const div = document.createElement('div');
    div.id = 'test-embed';
    div.classList.add('gist-visible');
    div.innerHTML = '<span>content</span>';
    document.body.appendChild(div);

    hideEmbedComponent('test-embed');

    expect(div.classList.contains('gist-visible')).toBe(false);
    expect(div.innerHTML).toBe('');
  });

  it('elementHasHeight returns true when element has non-zero height', () => {
    const div = document.createElement('div');
    div.id = 'test-embed';
    div.style.height = '100px';
    document.body.appendChild(div);

    expect(elementHasHeight('test-embed')).toBe(true);
  });

  it('elementHasHeight returns false when element has zero height', () => {
    const div = document.createElement('div');
    div.id = 'test-embed';
    div.style.height = '0px';
    document.body.appendChild(div);

    expect(elementHasHeight('test-embed')).toBe(false);
  });

  it('resizeComponent sets height on the element', () => {
    const div = document.createElement('div');
    div.id = 'gist-inst-1';
    document.body.appendChild(div);

    resizeComponent({ messageId: 'm1', instanceId: 'inst-1' }, { width: 400, height: 300 });

    expect(div.style.height).toBe('300px');
  });

  it('removeOverlayComponent removes the overlay element from DOM', () => {
    const overlay = document.createElement('div');
    overlay.id = 'gist-embed-message';
    document.body.appendChild(overlay);

    removeOverlayComponent();

    expect(document.getElementById('gist-embed-message')).toBeNull();
  });

  describe('showOverlayComponent dismiss listeners', () => {
    const resolvedProperties = {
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
    };

    function setupOverlay(exitClick: boolean): GistMessage {
      vi.mocked(resolveMessageProperties).mockReturnValue({ ...resolvedProperties, exitClick });
      document.body.innerHTML =
        '<div id="gist-embed-message"><div id="gist-overlay"><div class="gist-message"></div></div></div>';
      const message: GistMessage = { messageId: 'msg-1', instanceId: 'inst-1' };
      showOverlayComponent(message);
      return message;
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      removeOverlayComponent();
      vi.useRealTimers();
    });

    it('dismisses the message on overlay click when exitClick is enabled', () => {
      setupOverlay(true);
      vi.advanceTimersByTime(1000);

      document.getElementById('gist-overlay')?.dispatchEvent(new Event('click'));

      expect(mockGist.dismissMessage).toHaveBeenCalledWith('inst-1');
    });

    it('does not dismiss on overlay click before the arming delay has elapsed', () => {
      setupOverlay(true);

      document.getElementById('gist-overlay')?.dispatchEvent(new Event('click'));

      expect(mockGist.dismissMessage).not.toHaveBeenCalled();
    });

    it('dismisses the message on Escape key immediately when exitClick is enabled', () => {
      setupOverlay(true);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      expect(mockGist.dismissMessage).toHaveBeenCalledWith('inst-1');
    });

    it('does not dismiss on other keys when exitClick is enabled', () => {
      setupOverlay(true);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));

      expect(mockGist.dismissMessage).not.toHaveBeenCalled();
    });

    it('does not dismiss on Escape key when exitClick is disabled', () => {
      setupOverlay(false);

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      expect(mockGist.dismissMessage).not.toHaveBeenCalled();
    });

    it('stops listening for Escape after the overlay is removed', () => {
      setupOverlay(true);

      removeOverlayComponent();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      expect(mockGist.dismissMessage).not.toHaveBeenCalled();
    });
  });

  it('changeOverlayTitle sets the iframe title attribute', () => {
    const iframe = document.createElement('iframe');
    iframe.id = 'gist-inst-1';
    document.body.appendChild(iframe);

    changeOverlayTitle('inst-1', 'My message title');

    expect(iframe.title).toBe('My message title');
  });

  describe('loadTooltipComponent', () => {
    const baseOptions = {
      endpoint: 'https://api.example.com',
      siteId: 'site-1',
      messageId: 'msg-1',
      instanceId: 'inst-1',
      livePreview: false,
    };

    it('creates a tooltip wrapper and appends it to the body', () => {
      const message: GistMessage = { messageId: 'msg-1', instanceId: 'inst-1' };

      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);

      const wrapper = document.getElementById('gist-tooltip-inst-1');
      expect(wrapper).not.toBeNull();
      expect(wrapper?.parentNode).toBe(document.body);
    });

    it('renders the tooltip template with the correct iframe', () => {
      const message: GistMessage = { messageId: 'msg-1', instanceId: 'inst-1' };

      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);

      const iframe = document.getElementById('gist-inst-1') as HTMLIFrameElement | null;
      expect(iframe).not.toBeNull();
      expect(iframe?.src).toContain('https://view.example.com/index.html');
    });

    it('removes any existing tooltip wrapper for the same instance before creating a new one', () => {
      const message: GistMessage = { messageId: 'msg-1', instanceId: 'inst-1' };

      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);
      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);

      const wrappers = document.querySelectorAll('#gist-tooltip-inst-1');
      expect(wrappers.length).toBe(1);
    });

    it('attaches an iframe onload handler', () => {
      const message: GistMessage = { messageId: 'msg-1', instanceId: 'inst-1' };

      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);

      const iframe = document.getElementById('gist-inst-1') as HTMLIFrameElement | null;
      expect(iframe?.onload).toBeTypeOf('function');
    });

    it('cleans up existing position listeners before re-creating the tooltip', async () => {
      const mockCleanup = vi.fn();
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: mockCleanup, reposition: vi.fn() });

      vi.mocked(resolveMessageProperties).mockReturnValue({
        isInlineElement: false,
        elementId: '',
        hasRouteRule: false,
        routeRule: '',
        position: '',
        hasPosition: false,
        tooltipPosition: 'bottom',
        hasTooltipPosition: true,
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
      });

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);
      await showTooltipComponent(message);

      expect(mockCleanup).not.toHaveBeenCalled();

      loadTooltipComponent('https://view.example.com/index.html', message, baseOptions);

      expect(mockCleanup).toHaveBeenCalledTimes(1);
    });
  });

  describe('showTooltipComponent', () => {
    function setupTooltipWrapper(instanceId: string): HTMLElement {
      const wrapper = document.createElement('div');
      wrapper.id = `gist-tooltip-${instanceId}`;
      const tooltip = document.createElement('div');
      tooltip.className = 'gist-tooltip-outer';
      const container = document.createElement('div');
      container.className = 'gist-tooltip-container';
      const iframe = document.createElement('iframe');
      iframe.className = 'gist-tooltip-frame';
      container.appendChild(iframe);
      tooltip.appendChild(container);
      wrapper.appendChild(tooltip);
      document.body.appendChild(wrapper);
      return wrapper;
    }

    it('adds gist-visible class to the tooltip container and returns true when positioned', async () => {
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: vi.fn(), reposition: vi.fn() });
      setupTooltipWrapper('inst-1');
      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(true);
      const container = document.querySelector('.gist-tooltip-container');
      expect(container?.classList.contains('gist-visible')).toBe(true);
    });

    it('calls positionTooltip with the wrapper, selector, and position', async () => {
      setupTooltipWrapper('inst-1');
      vi.mocked(resolveMessageProperties).mockReturnValue({
        isInlineElement: false,
        elementId: '',
        hasRouteRule: false,
        routeRule: '',
        position: '',
        hasPosition: false,
        tooltipPosition: 'top',
        hasTooltipPosition: true,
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
      });

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el', tooltipPosition: 'top' } },
      };

      await showTooltipComponent(message);

      const tooltipElement = document.querySelector('.gist-tooltip-outer');
      expect(positionTooltip).toHaveBeenCalledWith(
        tooltipElement,
        '#target-el',
        'top',
        expect.objectContaining({ onDetach: expect.any(Function) })
      );
    });

    it('lets a tooltip follow a replaced target only while its route rule matches the page', async () => {
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: vi.fn(), reposition: vi.fn() });

      async function canFollowReplacedTargetWithRouteRule(routeRule: string): Promise<boolean> {
        setupTooltipWrapper('inst-1');
        vi.mocked(resolveMessageProperties).mockReturnValue({
          isInlineElement: false,
          elementId: '',
          hasRouteRule: true,
          routeRule,
          position: '',
          hasPosition: false,
          tooltipPosition: 'top',
          hasTooltipPosition: true,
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
        });
        await showTooltipComponent({
          messageId: 'msg-1',
          instanceId: 'inst-1',
          properties: { gist: { elementId: '#target-el', tooltipPosition: 'top' } },
        });
        const options = vi.mocked(positionTooltip).mock.lastCall?.[3];
        return options?.canFollowReplacedTarget?.() ?? true;
      }

      expect(await canFollowReplacedTargetWithRouteRule('^/$')).toBe(true);
      expect(await canFollowReplacedTargetWithRouteRule('^/settings')).toBe(false);
    });

    it('defaults tooltip position to bottom when not specified', async () => {
      setupTooltipWrapper('inst-1');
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
        persistent: false,
        exitClick: false,
        hasCustomWidth: false,
        isEmbed: false,
        embedFrequency: 'always' as const,
        embedLogView: false,
      });

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      await showTooltipComponent(message);

      expect(positionTooltip).toHaveBeenCalledWith(
        expect.any(HTMLElement),
        '#target-el',
        'bottom',
        expect.objectContaining({ onDetach: expect.any(Function) })
      );
    });

    it('returns false when positionTooltip returns null (target not found)', async () => {
      setupTooltipWrapper('inst-1');
      vi.mocked(positionTooltip).mockReturnValue(null);

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(false);
      const container = document.querySelector('.gist-tooltip-container');
      expect(container?.classList.contains('gist-visible')).toBe(false);
    });

    it('returns false and cleans up when tooltip container element is missing', async () => {
      const mockCleanup = vi.fn();
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: mockCleanup, reposition: vi.fn() });

      const wrapper = document.createElement('div');
      wrapper.id = 'gist-tooltip-inst-1';
      const tooltip = document.createElement('div');
      tooltip.className = 'gist-tooltip-outer';
      wrapper.appendChild(tooltip);
      document.body.appendChild(wrapper);

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(false);
      expect(mockCleanup).toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith('Tooltip container not found for instance inst-1');
    });

    it('returns false and cleans up when tooltip is hidden via display:none (no viewport fit)', async () => {
      setupTooltipWrapper('inst-1');
      const mockCleanup = vi.fn();

      vi.mocked(positionTooltip).mockImplementation((el) => {
        (el as HTMLElement).style.display = 'none';
        return { cleanup: mockCleanup, reposition: vi.fn() };
      });

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(false);
      expect(mockCleanup).toHaveBeenCalled();
      const container = document.querySelector('.gist-tooltip-container');
      expect(container?.classList.contains('gist-visible')).toBe(false);
    });

    it('logs and returns false when wrapper is not found', async () => {
      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(false);
      expect(log).toHaveBeenCalledWith('Tooltip wrapper not found for instance inst-1');
      expect(positionTooltip).not.toHaveBeenCalled();
    });

    it('logs and returns false when no target selector is provided', async () => {
      setupTooltipWrapper('inst-1');
      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(false);
      expect(log).toHaveBeenCalledWith('No target selector for tooltip inst-1');
      expect(positionTooltip).not.toHaveBeenCalled();

      const container = document.querySelector('.gist-tooltip-container');
      expect(container?.classList.contains('gist-visible')).toBe(false);
    });

    it('removes wrapper and clears handle when onDetach is invoked by position manager', async () => {
      let capturedOnDetach: (() => void) | undefined;
      const mockCleanup = vi.fn();
      vi.mocked(positionTooltip).mockImplementation((_el, _sel, _pos, options) => {
        capturedOnDetach = options?.onDetach;
        return { cleanup: mockCleanup, reposition: vi.fn() };
      });

      setupTooltipWrapper('inst-1');
      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);
      expect(result).toBe(true);
      expect(document.getElementById('gist-tooltip-inst-1')).not.toBeNull();

      capturedOnDetach!();

      expect(document.getElementById('gist-tooltip-inst-1')).toBeNull();

      // Subsequent hide should not call cleanup again since the map entry was cleared
      hideTooltipComponent(message);
      expect(mockCleanup).not.toHaveBeenCalled();
    });

    it('returns false without calling positionTooltip when ensureTargetInView returns false', async () => {
      vi.mocked(ensureTargetInView).mockResolvedValue(false);
      setupTooltipWrapper('inst-1');
      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(false);
      expect(ensureTargetInView).toHaveBeenCalled();
      expect(positionTooltip).not.toHaveBeenCalled();
    });

    it('proceeds to positionTooltip when ensureTargetInView returns true', async () => {
      vi.mocked(ensureTargetInView).mockResolvedValue(true);
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: vi.fn(), reposition: vi.fn() });
      setupTooltipWrapper('inst-1');
      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      const result = await showTooltipComponent(message);

      expect(result).toBe(true);
      expect(ensureTargetInView).toHaveBeenCalled();
      expect(positionTooltip).toHaveBeenCalled();
    });
  });

  describe('applyTooltipAppearance', () => {
    function addTooltip(instanceId: string): HTMLElement {
      const wrapper = document.createElement('div');
      wrapper.id = `gist-tooltip-${instanceId}`;
      wrapper.innerHTML = '<div class="gist-tooltip-container"></div>';
      document.body.appendChild(wrapper);
      return wrapper.querySelector('.gist-tooltip-container') as HTMLElement;
    }

    afterEach(() => {
      // A non-auto scheme stops the observer an auto test may have started.
      mockGist.config = { colorScheme: 'default' };
      applyColorSchemeChange();
      mockGist.config = undefined;
      mockGist.currentMessages = undefined;
      document.documentElement.style.colorScheme = '';
    });

    it('sets the arrow colors and shadow the step reports', () => {
      const container = addTooltip('appearance-1');

      applyTooltipAppearance(
        { messageId: 'm', instanceId: 'appearance-1' },
        {
          tooltipArrowColor: '#ffffff',
          tooltipArrowColorDark: '#111111',
          tooltipShadow: '0 2px 4px black',
        }
      );

      expect(container.style.getPropertyValue('--gist-tooltip-arrow-color')).toBe('#ffffff');
      expect(container.style.getPropertyValue('--gist-tooltip-arrow-color-dark')).toBe('#111111');
      expect(container.style.getPropertyValue('--gist-tooltip-shadow')).toBe('0 2px 4px black');
    });

    it('clears values a later step does not report', () => {
      const container = addTooltip('appearance-2');
      const message = { messageId: 'm', instanceId: 'appearance-2' };

      applyTooltipAppearance(message, { tooltipShadow: '0 2px 4px black' });
      applyTooltipAppearance(message, {});

      expect(container.style.getPropertyValue('--gist-tooltip-shadow')).toBe('');
    });

    it('keeps the applied appearance and still sets the scheme when no settings are reported', () => {
      mockGist.config = { colorScheme: 'default' };
      const container = addTooltip('appearance-3');
      const message = { messageId: 'm', instanceId: 'appearance-3' };

      applyTooltipAppearance(message, { tooltipShadow: '0 2px 4px black' });
      applyTooltipAppearance(message, undefined);

      expect(container.style.getPropertyValue('--gist-tooltip-shadow')).toBe('0 2px 4px black');
      expect(container.style.getPropertyValue('color-scheme')).toBe('light');
    });

    it.each([
      ['default', 'light'],
      ['system', 'light dark'],
    ] as const)('sets the color-scheme for %s', (colorScheme, expected) => {
      mockGist.config = { colorScheme };
      const container = addTooltip(`appearance-${colorScheme}`);

      applyTooltipAppearance({ messageId: 'm', instanceId: `appearance-${colorScheme}` }, {});

      expect(container.style.getPropertyValue('color-scheme')).toBe(expected);
    });

    it('does nothing when the tooltip is not mounted', () => {
      expect(() =>
        applyTooltipAppearance({ messageId: 'm', instanceId: 'missing' }, { tooltipShadow: 'x' })
      ).not.toThrow();
    });

    it('follows the host page color scheme on auto', () => {
      mockGist.config = { colorScheme: 'auto' };
      mockGist.currentMessages = [{ messageId: 'm', instanceId: 'appearance-auto' }];
      const container = addTooltip('appearance-auto');
      document.documentElement.style.colorScheme = 'dark';

      applyColorSchemeChange();

      expect(container.style.getPropertyValue('color-scheme')).toBe('dark');
    });
  });

  describe('hideTooltipComponent', () => {
    it('removes the tooltip wrapper from the DOM', () => {
      const wrapper = document.createElement('div');
      wrapper.id = 'gist-tooltip-inst-1';
      document.body.appendChild(wrapper);

      hideTooltipComponent({ messageId: 'msg-1', instanceId: 'inst-1' });

      expect(document.getElementById('gist-tooltip-inst-1')).toBeNull();
    });

    it('calls the position cleanup function when one exists', async () => {
      const wrapper = document.createElement('div');
      wrapper.id = 'gist-tooltip-inst-1';
      const tooltip = document.createElement('div');
      tooltip.className = 'gist-tooltip-outer';
      const container = document.createElement('div');
      container.className = 'gist-tooltip-container';
      const iframe = document.createElement('iframe');
      iframe.className = 'gist-tooltip-frame';
      container.appendChild(iframe);
      tooltip.appendChild(container);
      wrapper.appendChild(tooltip);
      document.body.appendChild(wrapper);

      const mockCleanup = vi.fn();
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: mockCleanup, reposition: vi.fn() });

      vi.mocked(resolveMessageProperties).mockReturnValue({
        isInlineElement: false,
        elementId: '',
        hasRouteRule: false,
        routeRule: '',
        position: '',
        hasPosition: false,
        tooltipPosition: 'bottom',
        hasTooltipPosition: true,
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
      });

      const message: GistMessage = {
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-el' } },
      };

      await showTooltipComponent(message);
      hideTooltipComponent(message);

      expect(mockCleanup).toHaveBeenCalled();
      expect(document.getElementById('gist-tooltip-inst-1')).toBeNull();
    });

    it('handles missing wrapper gracefully', () => {
      expect(() => {
        hideTooltipComponent({ messageId: 'msg-1', instanceId: 'inst-1' });
      }).not.toThrow();
    });
  });

  describe('color scheme resolution', () => {
    const baseOptions = {
      endpoint: 'https://api.example.com',
      siteId: 'site-1',
      messageId: 'msg-1',
      instanceId: 'inst-1',
      livePreview: false,
    };
    const message: GistMessage = { messageId: 'msg-1', instanceId: 'inst-1' };

    it('passes light only when colorScheme is default', () => {
      mockGist.config = { colorScheme: 'default' };

      loadTooltipComponent('https://example.com', message, baseOptions);

      expect(tooltipHTMLTemplate).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        'https://example.com',
        expect.any(String),
        'light only'
      );
    });

    it('passes light only when config is undefined', () => {
      mockGist.config = undefined;

      loadTooltipComponent('https://example.com', message, baseOptions);

      expect(tooltipHTMLTemplate).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        'https://example.com',
        expect.any(String),
        'light only'
      );
    });

    it('passes normal when colorScheme is system', () => {
      mockGist.config = { colorScheme: 'system' };

      loadTooltipComponent('https://example.com', message, baseOptions);

      expect(tooltipHTMLTemplate).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        'https://example.com',
        expect.any(String),
        'normal'
      );
    });

    it('passes normal when colorScheme is auto', () => {
      mockGist.config = { colorScheme: 'auto' };
      document.documentElement.style.colorScheme = 'dark';

      loadTooltipComponent('https://example.com', message, baseOptions);

      expect(tooltipHTMLTemplate).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Object),
        'https://example.com',
        expect.any(String),
        'normal'
      );

      document.documentElement.style.colorScheme = '';
    });
  });

  describe('clearAllTooltipHandles', () => {
    function setupTooltipWrapper(instanceId: string): HTMLElement {
      const wrapper = document.createElement('div');
      wrapper.id = `gist-tooltip-${instanceId}`;
      const tooltip = document.createElement('div');
      tooltip.className = 'gist-tooltip-outer';
      const container = document.createElement('div');
      container.className = 'gist-tooltip-container';
      const iframe = document.createElement('iframe');
      iframe.className = 'gist-tooltip-frame';
      container.appendChild(iframe);
      tooltip.appendChild(container);
      wrapper.appendChild(tooltip);
      document.body.appendChild(wrapper);
      return wrapper;
    }

    it('calls cleanup on all tracked tooltip handles', async () => {
      const cleanup1 = vi.fn();
      const cleanup2 = vi.fn();
      vi.mocked(positionTooltip)
        .mockReturnValueOnce({ cleanup: cleanup1, reposition: vi.fn() })
        .mockReturnValueOnce({ cleanup: cleanup2, reposition: vi.fn() });

      setupTooltipWrapper('inst-1');
      setupTooltipWrapper('inst-2');

      await showTooltipComponent({
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-1' } },
      });
      await showTooltipComponent({
        messageId: 'msg-2',
        instanceId: 'inst-2',
        properties: { gist: { elementId: '#target-2' } },
      });

      clearAllTooltipHandles();

      expect(cleanup1).toHaveBeenCalledTimes(1);
      expect(cleanup2).toHaveBeenCalledTimes(1);
    });

    it('removes all tooltip wrapper DOM elements', () => {
      setupTooltipWrapper('inst-1');
      setupTooltipWrapper('inst-2');

      expect(document.getElementById('gist-tooltip-inst-1')).not.toBeNull();
      expect(document.getElementById('gist-tooltip-inst-2')).not.toBeNull();

      clearAllTooltipHandles();

      expect(document.getElementById('gist-tooltip-inst-1')).toBeNull();
      expect(document.getElementById('gist-tooltip-inst-2')).toBeNull();
    });

    it('removes untracked tooltip wrappers that have no handle in the map', () => {
      setupTooltipWrapper('orphan-1');

      expect(document.getElementById('gist-tooltip-orphan-1')).not.toBeNull();

      clearAllTooltipHandles();

      expect(document.getElementById('gist-tooltip-orphan-1')).toBeNull();
    });

    it('does not throw when no handles are tracked', () => {
      expect(() => clearAllTooltipHandles()).not.toThrow();
    });

    it('clears the map so subsequent hideTooltipComponent does not double-cleanup', async () => {
      const mockCleanup = vi.fn();
      vi.mocked(positionTooltip).mockReturnValue({ cleanup: mockCleanup, reposition: vi.fn() });

      setupTooltipWrapper('inst-1');
      await showTooltipComponent({
        messageId: 'msg-1',
        instanceId: 'inst-1',
        properties: { gist: { elementId: '#target-1' } },
      });

      clearAllTooltipHandles();
      hideTooltipComponent({ messageId: 'msg-1', instanceId: 'inst-1' });

      expect(mockCleanup).toHaveBeenCalledTimes(1);
    });
  });
  describe('sendOptionsToIframe capabilities', () => {
    function iframeWithSpy(id: string): ReturnType<typeof vi.fn> {
      const postMessage = vi.fn();
      const iframe = document.createElement('iframe');
      iframe.id = id;
      document.body.appendChild(iframe);
      Object.defineProperty(iframe, 'contentWindow', {
        value: { postMessage },
        configurable: true,
      });
      return postMessage;
    }

    const baseOptions = {
      endpoint: 'https://api.test',
      siteId: 'site',
      messageId: 'msg-1',
      instanceId: 'instance-1',
      livePreview: false,
    };

    it('advertises every capability for a queue-delivered message', () => {
      const postMessage = iframeWithSpy('gist-frame-1');

      sendOptionsToIframe('gist-frame-1', { ...baseOptions });

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          capabilities: [
            'MultiStepDisplayTypes',
            'CrossPageStepNavigation',
            'Snooze',
            'TooltipShadow',
          ],
        }),
        '*'
      );
    });

    it('withholds display-type and cross-page capabilities from an embed', () => {
      const postMessage = iframeWithSpy('gist-frame-2');

      sendOptionsToIframe('gist-frame-2', { ...baseOptions, isEmbed: true });

      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ capabilities: ['Snooze'] }),
        '*'
      );
    });
  });
});
