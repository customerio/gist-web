import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../gist', () => ({
  default: {
    events: { dispatch: vi.fn(), on: vi.fn() },
  },
}));
vi.mock('../utilities/log', () => ({ log: vi.fn() }));
vi.mock('../utilities/dom', () => ({
  el: vi.fn((tag: string, attrs: Record<string, unknown> = {}) => {
    const element = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      (element as unknown as Record<string, unknown>)[k] = v;
    }
    return element;
  }),
  injectStylesheet: vi.fn(),
  appendToBody: vi.fn((element: HTMLElement) => {
    document.body.appendChild(element);
  }),
}));
vi.mock('./branding-manager', () => ({
  getBranding: vi.fn(() => null),
}));
vi.mock('./templates-manager', () => ({
  getTemplates: vi.fn(() => null),
}));
vi.mock('./inbox-config-manager', () => ({
  ensureInboxDependencies: vi.fn(() => Promise.resolve()),
}));
vi.mock('./inbox-message-manager', () => ({
  getInboxMessagesFromLocalStore: vi.fn(() => Promise.resolve([])),
  updateInboxMessageOpenState: vi.fn(() => Promise.resolve()),
  removeInboxMessage: vi.fn(() => Promise.resolve()),
}));
vi.mock('./message-component-manager', () => ({
  resolveRendererColorScheme: vi.fn(() => 'light'),
}));
vi.mock('@customerio/jist', () => {
  class MockJistTemplateElement extends HTMLElement {}
  return {
    default: MockJistTemplateElement,
    // Mirrors the real register(): guarded, so the many initializeInboxComponent
    // calls across this file don't attempt a second define in the shared registry
    register: vi.fn(() => {
      if (!customElements.get('jist-template')) {
        customElements.define('jist-template', MockJistTemplateElement);
      }
    }),
  };
});

import {
  initializeInboxComponent,
  updateInbox,
  destroyInbox,
  resetInboxComponentState,
} from './inbox-component-manager';
import { register as registerJistTemplate } from '@customerio/jist';
import Gist from '../gist';
import { injectStylesheet } from '../utilities/dom';
import { getBranding } from './branding-manager';
import { getTemplates } from './templates-manager';
import {
  getInboxMessagesFromLocalStore,
  updateInboxMessageOpenState,
  removeInboxMessage,
} from './inbox-message-manager';
import { resolveRendererColorScheme } from './message-component-manager';
import type { InboxMessage } from './inbox-message-manager';
import type { Branding, InboxPattern } from '../types';

function makeBranding(
  overrides: Partial<InboxPattern> = {},
  darkOverrides?: Partial<InboxPattern>
): Branding {
  return {
    theme: { heading: {} },
    patterns: {
      inbox: {
        floatingIcon: { background: '#010101', color: '#ffffff', svg: '<svg></svg>' },
        background: '#f1f1f1',
        cornerRadius: 8,
        borderColor: '#d9d9d9',
        dividerColor: '#d9d9d9',
        shadow: { color: '#00000026', offsetX: 0, offsetY: 2, blur: 8 },
        position: 'bottom-right',
        hoverBackground: '#f5f5f5',
        unreadIndicator: {
          showAlert: true,
          text: {
            fontSize: 8,
            fontWeight: 400,
            fontFamily: 'sans-serif',
            color: '#ffffff',
            lineHeight: 1.5,
          },
          background: '#e00000',
        },
        ...overrides,
      },
      ...(darkOverrides ? { modes: { dark: { inbox: darkOverrides } } } : {}),
    },
  };
}

function makeInboxMessage(overrides: Partial<InboxMessage> = {}): InboxMessage {
  return {
    messageId: 'm1',
    queueId: 'q1',
    opened: false,
    topics: ['cio_inbox_default'],
    ...overrides,
  };
}

class MockIntersectionObserver {
  static latest: MockIntersectionObserver | null = null;
  static latestListMiddle: MockIntersectionObserver | null = null;
  observed = new Set<Element>();
  constructor(
    private callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit
  ) {
    if (options?.rootMargin) {
      MockIntersectionObserver.latestListMiddle = this;
    } else {
      MockIntersectionObserver.latest = this;
    }
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
  disconnect() {
    this.observed.clear();
  }
}

function scrollTo(
  target: Element | undefined,
  {
    observer = MockIntersectionObserver.latest!,
    ratio = 1,
    isIntersecting,
  }: { observer?: MockIntersectionObserver; ratio?: number; isIntersecting?: boolean } = {}
) {
  if (!target) return;
  isIntersecting ??= ratio > 0;
  observer['callback'](
    [
      {
        target,
        isIntersecting,
        intersectionRatio: ratio,
      } as unknown as IntersectionObserverEntry,
    ],
    observer as unknown as IntersectionObserver
  );
}

function scrollIntoView(queueId: string) {
  const observer = MockIntersectionObserver.latest!;
  scrollTo([...observer.observed].find((r) => (r as HTMLElement).dataset.queueId === queueId));
}

function makeManyInboxMessages(count: number): InboxMessage[] {
  return Array.from({ length: count }, (_, i) =>
    makeInboxMessage({ messageId: `m${i}`, queueId: `q${i}`, priority: i })
  );
}

function mockMatchMedia(matches = false) {
  return vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe('inbox-component-manager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    document.body.innerHTML = '';
    resetInboxComponentState();
    vi.mocked(getBranding).mockReturnValue(null);
    vi.mocked(getTemplates).mockReturnValue(null);
    vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue([]);
    window.matchMedia = mockMatchMedia();
    MockIntersectionObserver.latest = null;
    MockIntersectionObserver.latestListMiddle = null;
    window.IntersectionObserver =
      MockIntersectionObserver as unknown as typeof IntersectionObserver;
  });

  describe('initializeInboxComponent', () => {
    it('injects inbox stylesheet', () => {
      initializeInboxComponent();

      expect(injectStylesheet).toHaveBeenCalledWith('gist-inbox-styles', expect.any(String));
    });

    it('registers messageInboxUpdated event listener', () => {
      initializeInboxComponent();

      expect(Gist.events.on).toHaveBeenCalledWith('messageInboxUpdated', expect.any(Function));
    });

    it('registers the jist-template custom element', () => {
      initializeInboxComponent();

      expect(registerJistTemplate).toHaveBeenCalledTimes(1);
    });
  });

  describe('updateInbox', () => {
    it('does not render button when no messages have cio_inbox topic', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage({ topics: ['other_topic'] })];

      await updateInbox(messages);

      expect(document.getElementById('gist-inbox-button')).toBeNull();
    });

    it('does not render button when branding is missing', async () => {
      vi.mocked(getBranding).mockReturnValue(null);
      const messages = [makeInboxMessage()];

      await updateInbox(messages);

      expect(document.getElementById('gist-inbox-button')).toBeNull();
    });

    it('renders button when inbox messages exist and branding is available', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage()];

      await updateInbox(messages);

      const button = document.getElementById('gist-inbox-button');
      expect(button).not.toBeNull();
      expect(button?.style.background).toBeTruthy();
    });

    it('renders unread badge with correct count', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [
        makeInboxMessage({ messageId: 'm1', opened: false }),
        makeInboxMessage({ messageId: 'm2', opened: true }),
        makeInboxMessage({ messageId: 'm3', opened: false }),
      ];

      await updateInbox(messages);

      const badge = document.getElementById('gist-inbox-badge');
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe('2');
    });

    it('hides badge when all messages are opened', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage({ opened: true })];

      await updateInbox(messages);

      expect(document.getElementById('gist-inbox-badge')).toBeNull();
    });

    it('hides badge when showAlert is false', async () => {
      vi.mocked(getBranding).mockReturnValue(
        makeBranding({
          unreadIndicator: {
            showAlert: false,
            text: {
              fontSize: 8,
              fontWeight: 400,
              fontFamily: 'sans-serif',
              color: '#fff',
              lineHeight: 1.5,
            },
            background: '#e00000',
          },
        })
      );
      const messages = [makeInboxMessage({ opened: false })];

      await updateInbox(messages);

      expect(document.getElementById('gist-inbox-badge')).toBeNull();
    });

    it('filters messages by cio_inbox topic prefix', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [
        makeInboxMessage({ messageId: 'm1', topics: ['cio_inbox_news'] }),
        makeInboxMessage({ messageId: 'm2', topics: ['alerts'] }),
        makeInboxMessage({ messageId: 'm3', topics: ['cio_inbox_updates'] }),
      ];

      await updateInbox(messages);

      const badge = document.getElementById('gist-inbox-badge');
      expect(badge?.textContent).toBe('2');
    });
  });

  describe('opening the panel', () => {
    it('marks a message opened only once its row is scrolled into view', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [
        makeInboxMessage({ messageId: 'm1', queueId: 'q1', opened: false }),
        makeInboxMessage({ messageId: 'm2', queueId: 'q2', opened: true }),
        makeInboxMessage({ messageId: 'm3', queueId: 'q3', opened: false }),
      ];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() => expect(MockIntersectionObserver.latest?.observed.size).toBe(2));
      expect(updateInboxMessageOpenState).not.toHaveBeenCalled();

      scrollIntoView('q1');

      expect(updateInboxMessageOpenState).toHaveBeenCalledTimes(1);
      expect(updateInboxMessageOpenState).toHaveBeenCalledWith('q1', true);
    });

    it('keeps the same rows when a message is only marked opened', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [
        makeInboxMessage({ messageId: 'm1', queueId: 'q1', opened: false }),
        makeInboxMessage({ messageId: 'm2', queueId: 'q2', opened: false }),
      ];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-panel--open')).not.toBeNull()
      );
      const rowsBefore = [...document.querySelectorAll('.gist-inbox-message-row')];

      await updateInbox([{ ...messages[0], opened: true }, messages[1]]);

      const rowsAfter = [...document.querySelectorAll('.gist-inbox-message-row')];
      expect(rowsAfter).toHaveLength(2);
      rowsAfter.forEach((row, i) => expect(row).toBe(rowsBefore[i]));
      expect(document.getElementById('gist-inbox-badge')?.textContent).toBe('1');
    });

    it('keeps watching a row whose open-state update failed', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage({ queueId: 'q1', opened: false })];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);
      vi.mocked(updateInboxMessageOpenState).mockRejectedValueOnce(new Error('offline'));

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() => expect(MockIntersectionObserver.latest?.observed.size).toBe(1));

      scrollIntoView('q1');
      await vi.waitFor(() => expect(updateInboxMessageOpenState).toHaveBeenCalledTimes(1));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(MockIntersectionObserver.latest?.observed.size).toBe(1);
    });

    it('ignores reports that arrive after the panel is closed', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = makeManyInboxMessages(25);
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      await updateInbox(messages);
      const button = document.getElementById('gist-inbox-button')!;
      button.click();
      await vi.waitFor(() => expect(MockIntersectionObserver.latest?.observed.size).toBe(21));
      const observer = MockIntersectionObserver.latest!;
      const row = document.querySelector('.gist-inbox-message-row')!;
      const trigger = document.getElementById('gist-inbox-load-more')!;

      button.click();
      scrollTo(row, { observer });
      scrollTo(trigger, { observer });
      button.click();

      await vi.waitFor(() =>
        expect(document.querySelectorAll('.gist-inbox-message-row')).toHaveLength(20)
      );
      expect(updateInboxMessageOpenState).not.toHaveBeenCalled();
    });

    it('does not mark a row opened when only a sliver of it is on screen', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage({ queueId: 'q1', opened: false })];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() => expect(MockIntersectionObserver.latest?.observed.size).toBe(1));

      scrollTo(document.querySelector('.gist-inbox-message-row')!, { ratio: 0.1 });

      expect(updateInboxMessageOpenState).not.toHaveBeenCalled();
    });

    it('marks a row opened once it covers the middle of the list', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage({ queueId: 'q1', opened: false })];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() =>
        expect(MockIntersectionObserver.latestListMiddle?.observed.size).toBe(1)
      );

      scrollTo(document.querySelector('.gist-inbox-message-row')!, {
        observer: MockIntersectionObserver.latestListMiddle!,
        ratio: 0,
        isIntersecting: true,
      });

      expect(updateInboxMessageOpenState).toHaveBeenCalledWith('q1', true);
    });

    it('does not mark a row whose message is already opened', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [makeInboxMessage({ queueId: 'q1', opened: true })];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-message-row')).not.toBeNull()
      );

      scrollTo(document.querySelector('.gist-inbox-message-row')!);

      expect(updateInboxMessageOpenState).not.toHaveBeenCalled();
    });

    it('keeps watching a redrawn row while its open-state update is in flight', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const messages = [
        makeInboxMessage({ messageId: 'm1', queueId: 'q1', opened: false, priority: 1 }),
        makeInboxMessage({ messageId: 'm2', queueId: 'q2', opened: false, priority: 2 }),
      ];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);
      let failUpdate: (error: Error) => void = () => {};
      vi.mocked(updateInboxMessageOpenState).mockReturnValueOnce(
        new Promise((_, reject) => {
          failUpdate = reject;
        })
      );

      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-panel--open')).not.toBeNull()
      );
      scrollIntoView('q1');

      await updateInbox([
        { ...messages[0], priority: 3 },
        { ...messages[1], priority: 2 },
      ]);
      failUpdate(new Error('offline'));
      await new Promise((resolve) => setTimeout(resolve, 0));

      const redrawnRow = document.querySelector('[data-queue-id="q1"]')!;
      expect(MockIntersectionObserver.latest!.observed.has(redrawnRow)).toBe(true);
    });

    it('watches a row again when its message goes back to unread', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      const message = makeInboxMessage({ queueId: 'q1', opened: true });
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue([message]);

      await updateInbox([message]);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-panel--open')).not.toBeNull()
      );
      const row = document.querySelector('.gist-inbox-message-row')!;
      expect(MockIntersectionObserver.latest!.observed.has(row)).toBe(false);

      await updateInbox([{ ...message, opened: false }]);
      expect(MockIntersectionObserver.latest!.observed.has(row)).toBe(true);

      await updateInbox([message]);
      expect(MockIntersectionObserver.latest!.observed.has(row)).toBe(false);
    });
  });

  describe('loading more messages', () => {
    async function openPanelWith(messages: InboxMessage[]) {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);
      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() => expect(document.getElementById('gist-inbox-panel')).not.toBeNull());
    }

    const rowCount = () => document.querySelectorAll('.gist-inbox-message-row').length;
    const loadMoreTrigger = () => document.getElementById('gist-inbox-load-more');
    const scrollToBottom = () => scrollTo(loadMoreTrigger() ?? undefined);

    it('shows the first 20 messages', async () => {
      await openPanelWith(makeManyInboxMessages(45));

      expect(rowCount()).toBe(20);
      expect(loadMoreTrigger()).not.toBeNull();
    });

    it('shows the next 20 each time the bottom is reached until all are shown', async () => {
      await openPanelWith(makeManyInboxMessages(45));

      scrollToBottom();
      await vi.waitFor(() => expect(rowCount()).toBe(40));
      expect(loadMoreTrigger()).not.toBeNull();

      scrollToBottom();
      await vi.waitFor(() => expect(rowCount()).toBe(45));
      expect(loadMoreTrigger()).toBeNull();
    });

    it('does not load more when every message fits in one batch', async () => {
      await openPanelWith(makeManyInboxMessages(20));

      expect(rowCount()).toBe(20);
      expect(loadMoreTrigger()).toBeNull();
    });

    it('keeps the rows already shown when the next batch loads', async () => {
      await openPanelWith(makeManyInboxMessages(45));
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-panel--open')).not.toBeNull()
      );
      const firstBatch = [...document.querySelectorAll('.gist-inbox-message-row')];

      scrollToBottom();
      await vi.waitFor(() => expect(rowCount()).toBe(40));

      const rows = [...document.querySelectorAll('.gist-inbox-message-row')];
      firstBatch.forEach((row, i) => expect(rows[i]).toBe(row));
    });

    it('goes back to the first 20 when the panel is closed and reopened', async () => {
      await openPanelWith(makeManyInboxMessages(45));
      scrollToBottom();
      await vi.waitFor(() => expect(rowCount()).toBe(40));

      const button = document.getElementById('gist-inbox-button')!;
      button.click();
      button.click();

      await vi.waitFor(() => expect(rowCount()).toBe(20));
    });

    it('does not mark messages past the shown batch as opened', async () => {
      await openPanelWith(makeManyInboxMessages(25));

      const observedIds = [...MockIntersectionObserver.latest!.observed]
        .map((el) => (el as HTMLElement).dataset.queueId)
        .filter(Boolean);

      expect(observedIds).toHaveLength(20);
      expect(observedIds).not.toContain('q24');
    });
  });

  describe('inbox action handling', () => {
    function setupPanelWithMessage(message: InboxMessage) {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue([message]);
      return message;
    }

    async function openPanelAndGetJist(): Promise<HTMLElement> {
      await updateInbox(await getInboxMessagesFromLocalStore());
      const button = document.getElementById('gist-inbox-button')!;
      button.click();
      await vi.waitFor(() => {
        expect(document.getElementById('gist-inbox-panel')).not.toBeNull();
      });
      return document.querySelector('jist-template')! as HTMLElement;
    }

    function fireAction(jistEl: HTMLElement, actionName: string, data: unknown) {
      const jist = jistEl as unknown as {
        onAction: (event: { name: string; data: unknown; meta: null }) => void;
      };
      jist.onAction({ name: actionName, data, meta: null });
    }

    it('dismiss behavior removes the message from the queue', async () => {
      setupPanelWithMessage(makeInboxMessage({ queueId: 'q1' }));
      const jistEl = await openPanelAndGetJist();

      fireAction(jistEl, 'myButton', { behavior: 'dismiss' });

      expect(removeInboxMessage).toHaveBeenCalledWith('q1');
      expect(Gist.events.dispatch).toHaveBeenCalledWith('inboxMessageAction', {
        message: expect.objectContaining({ queueId: 'q1' }),
        action: 'clicked',
        actionConfig: expect.objectContaining({ behavior: 'dismiss' }),
      });
    });

    it('openUrl behavior navigates to the URL', async () => {
      setupPanelWithMessage(makeInboxMessage());
      const jistEl = await openPanelAndGetJist();

      const hrefSpy = vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        href: '',
      } as unknown as Location);
      const assignSpy = vi.fn();
      Object.defineProperty(window.location, 'href', { set: assignSpy, configurable: true });

      fireAction(jistEl, 'myLink', { behavior: 'openUrl', action: 'https://example.com' });

      expect(assignSpy).toHaveBeenCalledWith('https://example.com');
      expect(removeInboxMessage).not.toHaveBeenCalled();
      hrefSpy.mockRestore();
    });

    it('openUrl with newTab opens in a new tab', async () => {
      setupPanelWithMessage(makeInboxMessage());
      const jistEl = await openPanelAndGetJist();

      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

      fireAction(jistEl, 'myLink', {
        behavior: 'openUrl',
        action: 'https://example.com',
        newTab: true,
      });

      expect(openSpy).toHaveBeenCalledWith('https://example.com', '_blank', 'noopener');
      openSpy.mockRestore();
    });

    it('dismiss property chains with openUrl to also remove the message', async () => {
      setupPanelWithMessage(makeInboxMessage({ queueId: 'q1' }));
      const jistEl = await openPanelAndGetJist();

      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

      fireAction(jistEl, 'myLink', {
        behavior: 'openUrl',
        action: 'https://example.com',
        dismiss: true,
      });

      expect(removeInboxMessage).toHaveBeenCalledWith('q1');
      openSpy.mockRestore();
    });

    it('performAction dispatches event without extra side effects', async () => {
      setupPanelWithMessage(makeInboxMessage({ queueId: 'q1' }));
      const jistEl = await openPanelAndGetJist();

      fireAction(jistEl, 'myAction', { behavior: 'performAction' });

      expect(removeInboxMessage).not.toHaveBeenCalled();
      expect(Gist.events.dispatch).toHaveBeenCalledWith('inboxMessageAction', {
        message: expect.objectContaining({ queueId: 'q1' }),
        action: 'clicked',
        actionConfig: expect.objectContaining({ behavior: 'performAction' }),
      });
    });

    it('reports a message marked opened after the panel was drawn as opened', async () => {
      const message = setupPanelWithMessage(makeInboxMessage({ queueId: 'q1', opened: false }));
      const jistEl = await openPanelAndGetJist();
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-panel--open')).not.toBeNull()
      );

      await updateInbox([{ ...message, opened: true }]);
      fireAction(jistEl, 'myAction', { behavior: 'performAction' });

      expect(Gist.events.dispatch).toHaveBeenCalledWith(
        'inboxMessageAction',
        expect.objectContaining({ message: expect.objectContaining({ opened: true }) })
      );
    });

    it('reports the clicked message when messages have no queueId', async () => {
      const first = makeInboxMessage({ messageId: 'm1', queueId: undefined, priority: 1 });
      const second = makeInboxMessage({ messageId: 'm2', queueId: undefined, priority: 2 });
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue([first, second]);
      const jistEl = await openPanelAndGetJist();

      fireAction(jistEl, 'myAction', { behavior: 'performAction' });

      expect(Gist.events.dispatch).toHaveBeenCalledWith(
        'inboxMessageAction',
        expect.objectContaining({ message: expect.objectContaining({ messageId: 'm1' }) })
      );
    });

    it('reports the current message when a kept row without a queueId is replaced', async () => {
      const first = makeInboxMessage({ messageId: 'm1', queueId: undefined });
      setupPanelWithMessage(first);
      const jistEl = await openPanelAndGetJist();
      await vi.waitFor(() =>
        expect(document.querySelector('.gist-inbox-panel--open')).not.toBeNull()
      );

      await updateInbox([{ ...first, messageId: 'm2' }]);
      expect(document.querySelector('jist-template')).toBe(jistEl);
      fireAction(jistEl, 'myAction', { behavior: 'performAction' });

      expect(Gist.events.dispatch).toHaveBeenCalledWith(
        'inboxMessageAction',
        expect.objectContaining({ message: expect.objectContaining({ messageId: 'm2' }) })
      );
    });

    it('ignores action when event data has no valid behavior', async () => {
      setupPanelWithMessage(makeInboxMessage());
      const jistEl = await openPanelAndGetJist();

      fireAction(jistEl, 'myAction', null);

      expect(removeInboxMessage).not.toHaveBeenCalled();
      expect(Gist.events.dispatch).not.toHaveBeenCalledWith(
        'inboxMessageAction',
        expect.objectContaining({ action: 'clicked' })
      );
    });
  });

  describe('destroyInbox', () => {
    it('removes button and panel from DOM', async () => {
      vi.mocked(getBranding).mockReturnValue(makeBranding());
      await updateInbox([makeInboxMessage()]);

      expect(document.getElementById('gist-inbox-button')).not.toBeNull();

      destroyInbox();

      expect(document.getElementById('gist-inbox-button')).toBeNull();
      expect(document.getElementById('gist-inbox-panel')).toBeNull();
    });
  });

  describe('color scheme integration', () => {
    async function openPanelAndGetJist(
      brandingOverrides?: Partial<InboxPattern>,
      darkOverrides?: Partial<InboxPattern>
    ): Promise<HTMLElement> {
      vi.mocked(getBranding).mockReturnValue(makeBranding(brandingOverrides, darkOverrides));
      const messages = [makeInboxMessage()];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);
      await updateInbox(messages);
      document.getElementById('gist-inbox-button')!.click();
      await vi.waitFor(() => {
        expect(document.getElementById('gist-inbox-panel')).not.toBeNull();
      });
      return document.querySelector('jist-template')! as HTMLElement;
    }

    it('sets jist mode to light when colorScheme resolves to light', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('light');
      const jistEl = await openPanelAndGetJist();
      expect((jistEl as unknown as { mode: string }).mode).toBe('light');
    });

    it('sets jist mode to dark when colorScheme resolves to dark', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('dark');
      const jistEl = await openPanelAndGetJist();
      expect((jistEl as unknown as { mode: string }).mode).toBe('dark');
    });

    it('sets jist mode to auto when colorScheme resolves to undefined', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue(undefined);
      const jistEl = await openPanelAndGetJist();
      expect((jistEl as unknown as { mode: string }).mode).toBe('auto');
    });

    it('registers colorSchemeChanged event listener on init', () => {
      initializeInboxComponent();
      expect(Gist.events.on).toHaveBeenCalledWith('colorSchemeChanged', expect.any(Function));
    });

    it('applies dark overrides to button when scheme is dark', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('dark');
      vi.mocked(getBranding).mockReturnValue(
        makeBranding({}, { floatingIcon: { background: '#ffffff', color: '#000000', svg: '' } })
      );

      await updateInbox([makeInboxMessage()]);

      const button = document.getElementById('gist-inbox-button')!;
      expect(button.style.background).toBe('rgb(255, 255, 255)');
      expect(button.style.color).toBe('rgb(0, 0, 0)');
    });

    it('applies dark overrides to panel when scheme is dark', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('dark');
      await openPanelAndGetJist({}, { background: '#1a1a1a', borderColor: '#666666' });

      const panel = document.getElementById('gist-inbox-panel')!;
      expect(panel.style.background).toBe('rgb(26, 26, 26)');
      expect(panel.style.border).toBe('1px solid rgb(102, 102, 102)');
    });

    it('uses base pattern when scheme is light even with dark overrides', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('light');
      vi.mocked(getBranding).mockReturnValue(makeBranding({}, { background: '#1a1a1a' }));

      await updateInbox([makeInboxMessage()]);

      const button = document.getElementById('gist-inbox-button')!;
      expect(button.style.background).toBe('rgb(1, 1, 1)');
    });

    it('deep merges nested dark overrides preserving unoverridden values', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('dark');
      vi.mocked(getBranding).mockReturnValue(
        makeBranding(
          {},
          { unreadIndicator: { background: '#ff9900' } as InboxPattern['unreadIndicator'] }
        )
      );

      await updateInbox([makeInboxMessage()]);

      const badge = document.getElementById('gist-inbox-badge')!;
      expect(badge.style.background).toBe('rgb(255, 153, 0)');
      expect(badge.style.color).toBe('rgb(255, 255, 255)');
    });

    it('re-renders inbox on colorSchemeChanged event', async () => {
      vi.mocked(resolveRendererColorScheme).mockReturnValue('light');
      vi.mocked(getBranding).mockReturnValue(
        makeBranding({}, { floatingIcon: { background: '#ffffff', color: '#000000', svg: '' } })
      );
      const messages = [makeInboxMessage()];
      vi.mocked(getInboxMessagesFromLocalStore).mockResolvedValue(messages);

      initializeInboxComponent();
      await vi.waitFor(() => {
        expect(document.getElementById('gist-inbox-button')).not.toBeNull();
      });

      expect(document.getElementById('gist-inbox-button')!.style.background).toBe('rgb(1, 1, 1)');

      vi.mocked(resolveRendererColorScheme).mockReturnValue('dark');

      const onCall = vi
        .mocked(Gist.events.on)
        .mock.calls.find(([event]) => event === 'colorSchemeChanged');
      const handler = onCall![1] as () => void;
      handler();

      await vi.waitFor(() => {
        expect(document.getElementById('gist-inbox-button')!.style.background).toBe(
          'rgb(255, 255, 255)'
        );
      });
    });
  });
});
