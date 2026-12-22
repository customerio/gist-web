import Gist from '../gist';
import { el, injectStylesheet, appendToBody } from '../utilities/dom';
import { log } from '../utilities/log';
import { getBranding } from './branding-manager';
import { getTemplates } from './templates-manager';
import { ensureInboxDependencies } from './inbox-config-manager';
import {
  getInboxMessagesFromLocalStore,
  updateInboxMessageOpenState,
  removeInboxMessage,
} from './inbox-message-manager';
import { getUserLocale } from './locale-manager';
import { resolveRendererColorScheme } from './message-component-manager';
import { INBOX_CSS } from './inbox-component-styles';
import type { InboxMessage } from './inbox-message-manager';
import type {
  InboxPattern,
  InboxActionConfig,
  InboxActionBehavior,
  Branding,
  DeepPartial,
} from '../types';
import { register as registerJistTemplate } from '@customerio/jist';
import type { JistMode } from '@customerio/jist';

const INBOX_STYLE_ID = 'gist-inbox-styles';
const BUTTON_ID = 'gist-inbox-button';
const BADGE_ID = 'gist-inbox-badge';
const PANEL_ID = 'gist-inbox-panel';
const MESSAGES_CONTAINER_ID = 'gist-inbox-messages';
const LOAD_MORE_ID = 'gist-inbox-load-more';
const INBOX_BATCH_SIZE = 20;
const SEEN_MARKER_CLASS = 'gist-inbox-seen-marker';

let initialized = false;
let panelOpen = false;
let visibleCount = INBOX_BATCH_SIZE;
let scrollObserver: IntersectionObserver | null = null;
let renderedStyleKey: string | null = null;
let shownMessages: InboxMessage[] = [];
const pendingOpenStateUpdates = new Set<string>();
// Opened messages. One set back to unread counts again only after its row leaves the screen.
const waitingForExit = new Set<string>();
let systemSchemeQuery: MediaQueryList | null = null;
let systemSchemeHandler: (() => void) | null = null;

function deepMerge<T extends object>(base: T, overrides: DeepPartial<T>): T {
  const result = { ...base } as Record<string, unknown>;
  const over = overrides as Record<string, unknown>;
  for (const key of Object.keys(over)) {
    const baseVal = result[key];
    const overrideVal = over[key];
    if (
      baseVal != null &&
      typeof baseVal === 'object' &&
      !Array.isArray(baseVal) &&
      overrideVal != null &&
      typeof overrideVal === 'object' &&
      !Array.isArray(overrideVal)
    ) {
      result[key] = deepMerge(
        baseVal as Record<string, unknown>,
        overrideVal as Record<string, unknown>
      );
    } else if (overrideVal !== undefined) {
      result[key] = overrideVal;
    }
  }
  return result as T;
}

function resolveInboxPattern(
  branding: Branding | null,
  rendererScheme: 'light' | 'dark' | undefined
): InboxPattern | null {
  const base = branding?.patterns?.inbox;
  if (!base) return null;
  const darkOverrides = branding?.patterns?.modes?.dark?.inbox;
  const isDark =
    rendererScheme === 'dark' || (rendererScheme == null && (systemSchemeQuery?.matches ?? false));
  if (isDark && darkOverrides) {
    return deepMerge(base, darkOverrides);
  }
  return base;
}

export function resetInboxComponentState(): void {
  initialized = false;
  panelOpen = false;
  visibleCount = INBOX_BATCH_SIZE;
  stopWatchingScroll();
  pendingOpenStateUpdates.clear();
  waitingForExit.clear();
  if (systemSchemeQuery && systemSchemeHandler) {
    systemSchemeQuery.removeEventListener('change', systemSchemeHandler);
  }
  systemSchemeQuery = null;
  systemSchemeHandler = null;
}

export function initializeInboxComponent(): void {
  if (initialized) return;
  initialized = true;

  registerJistTemplate();

  injectStylesheet(INBOX_STYLE_ID, INBOX_CSS);

  Gist.events.on('messageInboxUpdated', (messages: unknown) => {
    void updateInbox(messages as InboxMessage[]);
  });

  Gist.events.on('colorSchemeChanged', () => {
    void updateInbox();
  });

  systemSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
  systemSchemeHandler = () => {
    if (Gist.config?.colorScheme === 'system') {
      void updateInbox();
    }
  };
  systemSchemeQuery.addEventListener('change', systemSchemeHandler);

  void updateInbox();
}

export async function updateInbox(messages?: InboxMessage[]): Promise<void> {
  if (!messages) {
    messages = await getInboxMessagesFromLocalStore();
  }

  const inboxMessages = filterInboxMessages(messages);
  if (inboxMessages.length === 0) {
    destroyInbox();
    return;
  }

  let branding = getBranding();
  if (!branding) {
    await ensureInboxDependencies();
    branding = getBranding();
  }

  const rendererScheme = resolveRendererColorScheme(Gist.config?.colorScheme);
  const inboxPattern = resolveInboxPattern(branding, rendererScheme);
  if (!inboxPattern) {
    destroyInbox();
    return;
  }

  renderButton(inboxPattern, inboxMessages);

  if (panelOpen) {
    renderPanel(
      inboxPattern,
      inboxMessages.slice(0, visibleCount),
      inboxMessages.length > visibleCount,
      branding,
      rendererScheme ?? 'auto'
    );
  }
}

function markOpened(row: HTMLElement): void {
  const queueId = row.dataset.queueId;
  if (!queueId || pendingOpenStateUpdates.has(queueId)) return;
  pendingOpenStateUpdates.add(queueId);
  void updateInboxMessageOpenState(queueId, true)
    // Already logged. The row stays watched, so scrolling back to it retries.
    .catch(() => {})
    .finally(() => {
      pendingOpenStateUpdates.delete(queueId);
    });
}

function startWatchingScroll(): void {
  stopWatchingScroll();
  // No root, so rows past the window edge don't count.
  const observer = new IntersectionObserver((entries) => {
    // Reports queued before the panel closed or redrew still arrive after disconnect().
    if (observer !== scrollObserver) return;
    for (const entry of entries) {
      const target = entry.target as HTMLElement;
      if (target.id === LOAD_MORE_ID) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(target);
        visibleCount += INBOX_BATCH_SIZE;
        void updateInbox();
        continue;
      }
      const row = target.parentElement!;
      const queueId = row.dataset.queueId!;
      // A report queued before the message was marked opened can still arrive.
      if (shownMessages.find((message) => message.queueId === queueId)?.opened) continue;
      if (!entry.isIntersecting) waitingForExit.delete(queueId);
      else if (!waitingForExit.has(queueId)) markOpened(row);
    }
  });
  scrollObserver = observer;
}

function stopWatchingScroll(): void {
  scrollObserver?.disconnect();
  scrollObserver = null;
}

function filterInboxMessages(messages: InboxMessage[]): InboxMessage[] {
  return messages
    .filter((msg) => msg.topics?.some((t) => t.startsWith('cio_inbox')))
    .sort((a, b) => {
      const priorityDiff =
        (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER);
      if (priorityDiff !== 0) return priorityDiff;
      return new Date(b.sentAt ?? 0).getTime() - new Date(a.sentAt ?? 0).getTime();
    });
}

function renderButton(pattern: InboxPattern, messages: InboxMessage[]): void {
  let button = document.getElementById(BUTTON_ID);
  if (!button) {
    button = el('div', { id: BUTTON_ID });
    button.addEventListener('click', () => togglePanel());
    appendToBody(button);
  }

  const pos = positionStyles(pattern.position);
  button.style.background = pattern.floatingIcon.background;
  button.style.color = pattern.floatingIcon.color;
  button.style.boxShadow = '0 2px 8px rgba(0,0,0,0.15)';
  Object.assign(button.style, pos);

  if (!button.querySelector('svg')) {
    button.insertAdjacentHTML('afterbegin', pattern.floatingIcon.svg);
  }

  const unopenedCount = messages.filter((m) => !m.opened).length;
  renderBadge(button, pattern, unopenedCount);
}

function renderBadge(button: HTMLElement, pattern: InboxPattern, count: number): void {
  let badge = document.getElementById(BADGE_ID);

  if (count === 0 || !pattern.unreadIndicator.showAlert) {
    badge?.remove();
    return;
  }

  if (!badge) {
    badge = el('span', { id: BADGE_ID });
    button.appendChild(badge);
  }

  const indicator = pattern.unreadIndicator;
  badge.textContent = String(count);
  badge.style.background = indicator.background;
  badge.style.color = indicator.text.color;
  badge.style.fontSize = `${indicator.text.fontSize}px`;
  badge.style.fontWeight = String(indicator.text.fontWeight);
  badge.style.fontFamily = indicator.text.fontFamily;
  badge.style.lineHeight = String(indicator.text.lineHeight);
}

function togglePanel(): void {
  if (panelOpen) {
    closePanel();
  } else {
    openPanel();
  }
}

function openPanel(): void {
  panelOpen = true;
  void updateInbox();
}

function closePanel(): void {
  panelOpen = false;
  visibleCount = INBOX_BATCH_SIZE;
  stopWatchingScroll();
  waitingForExit.clear();
  document.getElementById(PANEL_ID)?.classList.remove('gist-inbox-panel--open');
}

function renderPanel(
  pattern: InboxPattern,
  messages: InboxMessage[],
  hasMore: boolean,
  branding: Branding | null,
  jistMode: JistMode
): void {
  let panel = document.getElementById(PANEL_ID);

  const isNew = !panel;
  const wasOpen = panel?.classList.contains('gist-inbox-panel--open') ?? false;
  if (isNew) {
    panel = el('div', { id: PANEL_ID });
    appendToBody(panel);
  }
  panel = panel!;

  const pos = positionStyles(pattern.position, true);
  panel.style.background = pattern.background;
  panel.style.borderRadius = `${pattern.cornerRadius}px`;
  panel.style.border = `1px solid ${pattern.borderColor}`;
  panel.style.boxShadow = `${pattern.shadow.offsetX}px ${pattern.shadow.offsetY}px ${pattern.shadow.blur}px ${pattern.shadow.color}`;
  Object.assign(panel.style, pos);

  let container = document.getElementById(MESSAGES_CONTAINER_ID);
  if (!container) {
    container = el('div', { id: MESSAGES_CONTAINER_ID });
    panel.appendChild(container);
  }

  const templates = getTemplates() as Record<string, unknown> | null;

  // Rows don't show whether a message is opened, so they're kept when only that changes.
  const styleKey = JSON.stringify([pattern, branding?.theme, templates, jistMode]);
  const keepRows =
    wasOpen &&
    scrollObserver !== null &&
    styleKey === renderedStyleKey &&
    shownMessages.length <= messages.length &&
    shownMessages.every((shown, index) => rowKey(shown) === rowKey(messages[index]));
  const firstNewRow = keepRows ? shownMessages.length : 0;

  const scrollTop = wasOpen ? container.scrollTop : 0;
  if (!keepRows) {
    container.innerHTML = '';
    startWatchingScroll();
  }

  shownMessages = messages;
  for (let index = firstNewRow; index < messages.length; index++) {
    if (index > 0) container.appendChild(renderDivider(pattern));
    container.appendChild(
      renderRow(messages[index], index, pattern, branding, templates, jistMode)
    );
  }
  renderedStyleKey = styleKey;

  placeLoadMoreTrigger(container, hasMore);
  watchUnopenedRows(container, messages);

  // Redrawing every row would otherwise jump back to the top.
  if (!keepRows) container.scrollTop = scrollTop;

  if (isNew) {
    requestAnimationFrame(() => {
      panel!.classList.add('gist-inbox-panel--open');
    });
  } else {
    panel.classList.add('gist-inbox-panel--open');
  }
}

function rowKey(message: InboxMessage): string {
  return JSON.stringify([
    message.queueId,
    (message as Record<string, unknown>).type,
    message.properties,
  ]);
}

function renderRow(
  message: InboxMessage,
  index: number,
  pattern: InboxPattern,
  branding: Branding | null,
  templates: Record<string, unknown> | null,
  jistMode: JistMode
): HTMLElement {
  const row = el('div', { className: 'gist-inbox-message-row' });
  row.style.padding = '12px 16px';
  row.style.cursor = 'pointer';
  row.addEventListener('mouseenter', () => {
    row.style.background = pattern.hoverBackground;
  });
  row.addEventListener('mouseleave', () => {
    row.style.background = '';
  });
  if (message.queueId) {
    row.dataset.queueId = message.queueId;
  }

  const jistEl = document.createElement('jist-template');
  row.appendChild(jistEl);
  // A row counts as seen once its middle is on screen: half of a short row, or half the list for a tall one.
  row.appendChild(el('div', { className: SEEN_MARKER_CLASS }));

  const jist = jistEl as unknown as {
    template: string | null;
    templates: Record<string, unknown>;
    data: Record<string, unknown>;
    theme: Record<string, unknown> | null;
    mode: JistMode;
    formatDate: ((isoString: string, name: string) => string) | null;
    onAction:
      | ((event: { name: string; data: unknown; meta: Record<string, unknown> | null }) => void)
      | null;
  };

  jist.onAction = (event) => {
    log(`Inbox action: ${event.name}`);

    const actionConfig = parseActionConfig(event.data);
    if (!actionConfig) return;

    // Kept rows can outlive the message they were drawn with, so report the current one.
    handleInboxAction(shownMessages[index], actionConfig);
  };

  if (templates) {
    jist.templates = templates;
  }

  if (branding?.theme) {
    jist.theme = branding.theme as Record<string, unknown>;
  }

  jist.mode = jistMode;
  const language = message.properties?.language;
  jist.formatDate = (isoString) =>
    formatRelativeDate(isoString, typeof language === 'string' ? language : undefined);
  jist.data = (message.properties ?? {}) as unknown as Record<string, unknown>;

  jist.template = ((message as Record<string, unknown>).type as string) ?? null;

  return row;
}

function renderDivider(pattern: InboxPattern): HTMLElement {
  const divider = el('div', { className: 'gist-inbox-divider' });
  divider.style.height = '1px';
  divider.style.background = pattern.dividerColor;
  divider.style.margin = '0';
  return divider;
}

function placeLoadMoreTrigger(container: HTMLElement, hasMore: boolean): void {
  let trigger = document.getElementById(LOAD_MORE_ID);
  if (!hasMore) {
    if (trigger) scrollObserver?.unobserve(trigger);
    trigger?.remove();
    return;
  }
  trigger ??= el('div', { id: LOAD_MORE_ID });
  container.appendChild(trigger);
  scrollObserver?.observe(trigger);
}

function watchUnopenedRows(container: HTMLElement, messages: InboxMessage[]): void {
  container.querySelectorAll<HTMLElement>('.gist-inbox-message-row').forEach((row, index) => {
    const message = messages[index];
    const marker = row.querySelector<HTMLElement>(`:scope > .${SEEN_MARKER_CLASS}`);
    if (!message.queueId || !marker) return;
    if (message.opened) {
      scrollObserver?.unobserve(marker);
      waitingForExit.add(message.queueId);
    } else {
      scrollObserver?.observe(marker);
    }
  });
}

export function destroyInbox(): void {
  closePanel();
  document.getElementById(BUTTON_ID)?.remove();
  document.getElementById(PANEL_ID)?.remove();
}

function isSafeUrl(url: string): boolean {
  try {
    const parsed = new URL(url, window.location.href);
    return parsed.protocol !== 'javascript:';
  } catch {
    return false;
  }
}

function handleInboxAction(message: InboxMessage, config: InboxActionConfig): void {
  if ((config.behavior === 'openUrl' || config.behavior === 'openDeeplink') && config.action) {
    if (!isSafeUrl(config.action)) {
      log(`Blocked unsafe URL: ${config.action}`);
    } else if (config.newTab) {
      window.open(config.action, '_blank', 'noopener');
    } else {
      window.location.href = config.action;
    }
  }

  if (config.behavior === 'dismiss' || config.dismiss) {
    if (message.queueId) {
      void removeInboxMessage(message.queueId);
    }
  }

  Gist.events.dispatch('inboxMessageAction', {
    message,
    action: 'clicked',
    actionConfig: config,
  });
}

function parseActionConfig(data: unknown): InboxActionConfig | null {
  if (!data || typeof data !== 'object') return null;

  const obj = data as Record<string, unknown>;
  const validBehaviors: InboxActionBehavior[] = [
    'openUrl',
    'dismiss',
    'openDeeplink',
    'performAction',
  ];
  if (
    typeof obj.behavior !== 'string' ||
    !validBehaviors.includes(obj.behavior as InboxActionBehavior)
  )
    return null;

  return {
    behavior: obj.behavior as InboxActionBehavior,
    action: typeof obj.action === 'string' ? obj.action : undefined,
    name: typeof obj.name === 'string' ? obj.name : undefined,
    dismiss: typeof obj.dismiss === 'boolean' ? obj.dismiss : undefined,
    newTab: typeof obj.newTab === 'boolean' ? obj.newTab : undefined,
  };
}

const RELATIVE_TIME_UNITS: [number, Intl.RelativeTimeFormatUnit, number][] = [
  [60, 'second', 1],
  [3600, 'minute', 60],
  [86400, 'hour', 3600],
  [2592000, 'day', 86400],
  [31536000, 'month', 2592000],
  [Infinity, 'year', 31536000],
];

const formatters = new Map<string, Intl.RelativeTimeFormat>();

function formatterFor(locale: string): Intl.RelativeTimeFormat {
  let formatter = formatters.get(locale);
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    formatters.set(locale, formatter);
  }
  return formatter;
}

function getRelativeTimeFormatter(messageLanguage?: string): Intl.RelativeTimeFormat {
  if (messageLanguage && isSupportedLocale(messageLanguage)) {
    return formatterFor(messageLanguage);
  }
  return formatterFor(getUserLocale());
}

// The constructor quietly swaps an unsupported language for the browser default, skipping the user's locale.
function isSupportedLocale(locale: string): boolean {
  try {
    return Intl.RelativeTimeFormat.supportedLocalesOf(locale).length > 0;
  } catch {
    return false;
  }
}

function formatRelativeDate(isoString: string, messageLanguage?: string): string {
  const diffSeconds = Math.round((Date.now() - new Date(isoString).getTime()) / 1000);
  if (Number.isNaN(diffSeconds)) return isoString;

  const [, unit, divisor] = RELATIVE_TIME_UNITS.find(
    ([threshold]) => Math.abs(diffSeconds) < threshold
  )!;
  return getRelativeTimeFormatter(messageLanguage).format(-Math.round(diffSeconds / divisor), unit);
}

function positionStyles(position: string, isPanel = false): Record<string, string> {
  const offset = isPanel ? '' : '24px';
  const panelBottom = '96px';

  switch (position) {
    case 'bottom-left':
      return isPanel
        ? { bottom: panelBottom, left: '24px', right: '', top: '' }
        : { bottom: offset, left: offset, right: '', top: '' };
    case 'top-right':
      return isPanel
        ? { top: panelBottom, right: '24px', bottom: '', left: '' }
        : { top: offset, right: offset, bottom: '', left: '' };
    case 'top-left':
      return isPanel
        ? { top: panelBottom, left: '24px', bottom: '', right: '' }
        : { top: offset, left: offset, bottom: '', right: '' };
    case 'bottom-right':
    default:
      return isPanel
        ? { bottom: panelBottom, right: '24px', left: '', top: '' }
        : { bottom: offset, right: offset, left: '', top: '' };
  }
}
