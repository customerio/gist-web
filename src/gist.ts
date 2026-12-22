import EventEmitter from './utilities/event-emitter';
import { log } from './utilities/log';
import { clearExpiredFromLocalStore, isSessionBeingPersisted } from './utilities/local-storage';
import {
  startQueueListener,
  checkMessageQueue,
  checkCurrentMessagesAfterRouteChange,
  stopSSEListener,
} from './managers/queue-manager';
import {
  setUserToken,
  clearUserToken,
  getUserToken,
  useGuestSession,
  isUserNamedByJwt,
} from './managers/user-manager';
import { setUserJwt, applyUserTokenChange } from './managers/user-jwt-manager';
import {
  showMessage,
  embedMessage,
  hideMessage,
  removePersistentMessage,
  logBroadcastDismissedLocally,
  claimDismissal,
  releaseDismissal,
  type HideReason,
} from './managers/message-manager';
import { fetchMessageByInstanceId } from './utilities/message-utils';
import {
  sendDisplaySettingsToIframe,
  clearAllTooltipHandles,
  startColorSchemeObserver,
  applyColorSchemeChange,
} from './managers/message-component-manager';
import { setUserLocale } from './managers/locale-manager';
import {
  setCustomAttribute,
  clearCustomAttributes,
  removeCustomAttribute,
} from './managers/custom-attribute-manager';
import { setupPreview } from './utilities/preview-mode';
import {
  renderEmbed,
  renderEmbeds,
  readEmbedPayloads,
  clearEmbedState,
} from './managers/embed-manager';
import { setupDebugOverlay } from './utilities/debug-mode';
import { warnOfRendererEndpointProblems } from './services/settings';
import {
  getInboxMessagesFromLocalStore,
  updateInboxMessageOpenState,
  removeInboxMessage,
} from './managers/inbox-message-manager';
import { isInboxEnabled, initializeInboxFromCache } from './managers/inbox-config-manager';
import { destroyInbox } from './managers/inbox-component-manager';
import { SDK_VERSION } from './version';
import type { GistConfig, GistMessage, DisplaySettings, ColorScheme, EmbedPayload } from './types';
import type { InboxMessage } from './managers/inbox-message-manager';

const ROUTE_INIT_GRACE_PERIOD_MS = 2000;

// One SDK instance serves every embed on the page, so the payloads have to agree
// on which site they belong to. A disagreement is a snippet mix-up worth saying
// out loud rather than resolving by document order.
function resolvePayloadSiteId(payloads: EmbedPayload[]): string {
  const siteIds = [...new Set(payloads.map((payload) => payload.siteId).filter(Boolean))];
  if (siteIds.length > 1) {
    console.warn(
      `Gist: embed payloads on this page declare different site ids (${siteIds.join(', ')}); using "${siteIds[0]}".`
    );
  }
  return siteIds[0] ?? '';
}

export default class Gist {
  static readonly version: string = SDK_VERSION;
  static events: EventEmitter;
  static config: GistConfig;
  static initialized: boolean;
  static currentMessages: GistMessage[];
  static overlayInstanceId: string | null;
  static currentRoute: string | null;
  static routeInitialized: boolean;
  static isDocumentVisible: boolean;

  static async setup(config: GistConfig): Promise<void> {
    if (this.initialized) {
      // Deliberately not the debug-gated log(): an embed-only auto-init has
      // swallowed a real setup, so in-app delivery will never start on this
      // page. That is a page misconfiguration support needs to see.
      if (this.config?.embedOnly && !config.embedOnly) {
        console.warn(
          'Gist: setup() was called after the SDK had already initialized in embed-only mode, ' +
            'so in-app delivery will not start. Call setup() before mounting embeds.'
        );
      }
      log('Gist SDK already initialized, skipping setup.');
      return;
    }
    this.initialized = true;
    this.events = new EventEmitter();
    this.config = {
      useAnonymousSession: config.useAnonymousSession ?? false,
      siteId: config.siteId,
      dataCenter: config.dataCenter,
      env: config.env ?? 'prod',
      logging: config.logging ?? false,
      experiments: config.experiments ?? false,
      colorScheme: config.colorScheme ?? 'default',
      embedOnly: config.embedOnly ?? false,
      endpoints: config.endpoints,
    };
    this.currentMessages = [];
    clearAllTooltipHandles();
    this.overlayInstanceId = null;
    this.currentRoute = null;
    this.routeInitialized = false;
    this.isDocumentVisible = true;
    // Embed-only hosts run none of the delivery machinery: there is no user to
    // pull a queue for, no inbox, and a stray preview param on a customer's
    // page must not raise a preview bar. The debug overlay stays available —
    // it only activates on an explicit query param, and it is as useful for
    // diagnosing an embed as anything else.
    this.config.isPreviewSession = this.config.embedOnly ? false : setupPreview();
    setupDebugOverlay();
    clearExpiredFromLocalStore();
    if (!this.config.embedOnly) {
      initializeInboxFromCache();
    }
    if (this.config.colorScheme === 'auto') {
      startColorSchemeObserver();
    }
    warnOfRendererEndpointProblems();

    log(
      `Setup complete on ${this.config.env} environment${this.config.embedOnly ? ' in embed-only mode' : ''}.`
    );

    if (this.config.embedOnly) {
      return;
    }

    if (
      !this.config.isPreviewSession &&
      this.config.useAnonymousSession &&
      !new URLSearchParams(location.search).has('ajs_uid')
    ) {
      useGuestSession();
    }

    await startQueueListener();

    setTimeout(() => {
      if (!this.routeInitialized) {
        this.routeInitialized = true;
        void checkMessageQueue();
      }
    }, ROUTE_INIT_GRACE_PERIOD_MS);

    document.addEventListener(
      'visibilitychange',
      async () => {
        if (document.visibilityState === 'hidden') {
          this.isDocumentVisible = false;
        } else {
          this.isDocumentVisible = true;
          await checkMessageQueue();
        }
      },
      false
    );
  }

  static setupDebugOverlay(): void {
    setupDebugOverlay();
  }

  static async setCurrentRoute(route: string): Promise<void> {
    this.routeInitialized = true;
    this.currentRoute = route;
    log(`Current route set to: ${route}`);
    await checkCurrentMessagesAfterRouteChange();
    await checkMessageQueue();
    this.events?.dispatch('routeChanged', route);
  }

  static async setUserToken(userToken: string, expiryDate?: Date): Promise<void> {
    if (this.config.isPreviewSession) return;
    // Embed-only mode owns no user state: identifying a visitor must not bring
    // the queue up behind the host's back, which is what setting a token
    // otherwise does.
    if (this.config.embedOnly) {
      log('Embed-only mode, ignoring user token.');
      return;
    }
    // While a stored JWT names the user, the JWT decides who that is. Data
    // Pipelines JS passes the site's own user id here on every identify, so the
    // token is only kept for when no JWT names anyone.
    if (isUserNamedByJwt()) {
      setUserToken(userToken, expiryDate);
      log('User token kept for later: the user JWT names the user.');
      return;
    }
    // Before the first await, so this never drops a JWT the app sets right after it.
    if (setUserToken(userToken, expiryDate)) {
      applyUserTokenChange();
      // Only a change of user restarts the stream. Data Pipelines JS sets the
      // same user on every page load and identify, and that keeps the stream.
      stopSSEListener(true);
    }
    await startQueueListener();
  }

  /**
   * Hands over the JWT the site's backend signed for the signed-in person. It's
   * kept in gist-web's storage, so every tab and later page load sends it with
   * their requests to Gist, until clearUserToken(), this page's null, a new JWT
   * or 30 days end it. While its sub names a person, that person is the user:
   * gist-web files what it caches under the sub and sends it as the user token,
   * and setUserToken() only keeps its token for later. A JWT this page handed
   * over before can't replace a newer one another tab stored, and null clears
   * only the JWT this page left in storage. The queue is fetched straight away
   * whenever the value changes, so a site can call this as often as it likes.
   * Callable before setup(); ignored in a preview session and in embed-only mode.
   * When Gist rejects the JWT, `userJwtRejected` fires once per JWT value in each
   * tab, and that tab's queue fetches pause until a different JWT or user.
   */
  static async setUserJwt(jwt: string | null): Promise<void> {
    // A preview runs on the tab's sessionStorage from its first page on, so its
    // later pages are known to be previews before setup() too.
    if (this.config?.isPreviewSession || !isSessionBeingPersisted()) return;
    if (this.config?.embedOnly) {
      log('Embed-only mode, ignoring user JWT.');
      return;
    }
    // Stored before the first await, like a change of user token.
    const userChanged = setUserJwt(jwt);
    // Before setup(), setup starts the queue for whoever the JWT names.
    if (!userChanged || !this.initialized) return;
    stopSSEListener(true);
    await startQueueListener();
  }

  static setUserLocale(userLocale: string): void {
    setUserLocale(userLocale);
  }

  static setColorScheme(colorScheme: ColorScheme): void {
    this.config.colorScheme = colorScheme;
    applyColorSchemeChange();
    log(`Color scheme set to: ${colorScheme}`);
  }

  static setCustomAttribute(key: string, value: unknown): boolean {
    return setCustomAttribute(key, value);
  }

  static clearCustomAttributes(): void {
    clearCustomAttributes();
  }

  static removeCustomAttribute(key: string): boolean {
    return removeCustomAttribute(key);
  }

  static async clearUserToken(): Promise<void> {
    if (this.config.isPreviewSession) return;
    if (this.config.embedOnly) {
      log('Embed-only mode, ignoring user token reset.');
      return;
    }
    const previousUserToken = getUserToken();
    clearUserToken();
    if (this.config.useAnonymousSession) {
      useGuestSession();
    }
    // Data Pipelines JS clears the user on every page load of a visitor it can't
    // name, who then stays the same guest and keeps the polling schedule.
    applyUserTokenChange(getUserToken() !== previousUserToken);
    destroyInbox();
    stopSSEListener(true);
    await startQueueListener();
  }

  static async dismissMessage(instanceId: string): Promise<void> {
    const message = fetchMessageByInstanceId(instanceId);
    if (!message) return;
    if (!claimDismissal(instanceId)) return;
    try {
      await removePersistentMessage(message);
      await logBroadcastDismissedLocally(message);
      await hideMessage(message);
      await checkMessageQueue();
    } finally {
      releaseDismissal(instanceId);
    }
  }

  static async embedMessage(message: GistMessage, elementId: string): Promise<string | null> {
    const messageResponse = embedMessage(message, elementId);
    return messageResponse?.instanceId ?? null;
  }

  /**
   * Renders a message the host supplies directly — no queue, no campaign —
   * into an element on the page, honouring the payload's frequency rule.
   * Auto-initializes the SDK in embed-only mode when nothing else has set it up.
   */
  static async embed(payload: EmbedPayload): Promise<string | null> {
    if (!this.initialized) {
      await this.setup({ siteId: payload.siteId ?? '', embedOnly: true });
    }
    return renderEmbed(payload);
  }

  /**
   * Renders every embed payload declared on the page. Safe to call more than
   * once: already-rendered embeds are skipped, so a host can call it again
   * after injecting markup.
   */
  static async mountEmbeds(): Promise<string[]> {
    // Read before initializing: a page with no embeds must not be locked into
    // embed-only mode by a snippet that calls this unconditionally, and the
    // site the embeds belong to is only knowable from their payloads.
    const payloads = readEmbedPayloads();
    if (payloads.length === 0) {
      return [];
    }
    if (!this.initialized) {
      await this.setup({ siteId: resolvePayloadSiteId(payloads), embedOnly: true });
    }
    return renderEmbeds(payloads);
  }

  /** Forgets an embed's stored frequency state so it becomes eligible again. */
  static resetEmbed(embedId: string): void {
    clearEmbedState(embedId);
  }

  static async showMessage(message: GistMessage): Promise<string | null> {
    const messageResponse = await showMessage(message);
    return messageResponse?.instanceId ?? null;
  }

  static updateMessageDisplaySettings(
    instanceId: string,
    displaySettings: DisplaySettings
  ): boolean {
    const message = fetchMessageByInstanceId(instanceId);
    if (message) {
      message.displaySettings = displaySettings;
      sendDisplaySettingsToIframe(message);
      return true;
    }
    return false;
  }

  // Actions

  static messageShown(message: GistMessage): void {
    log(`Message shown: ${message.messageId}`);
    this.events.dispatch('messageShown', message);
  }

  static messageDismissed(message: GistMessage | null, reason: HideReason = 'dismissed'): void {
    if (message !== null) {
      log(`Message dismissed: ${message.messageId} (${reason})`);
      this.events.dispatch('messageDismissed', { ...message, dismissReason: reason });
    }
  }

  static messageError(message: GistMessage): void {
    log(`Message error: ${message.messageId}`);
    this.events.dispatch('messageError', message);
  }

  static messageAction(message: GistMessage, action: string, name: string): void {
    log(
      `Message action: ${message.currentRoute}, ${action} with name ${name} on ${message.instanceId}`
    );
    this.events.dispatch('messageAction', { message, action, name });
  }

  // Inbox Messages

  static async getInboxUnopenedCount(): Promise<number> {
    const messages = await getInboxMessagesFromLocalStore();
    return messages.filter((msg) => !msg.opened).length;
  }

  static async getInboxMessages(): Promise<InboxMessage[]> {
    return await getInboxMessagesFromLocalStore();
  }

  static async updateInboxMessageOpenState(queueId: string, opened: boolean): Promise<void> {
    return await updateInboxMessageOpenState(queueId, opened);
  }

  static async removeInboxMessage(queueId: string): Promise<void> {
    return await removeInboxMessage(queueId);
  }

  static isInboxEnabled(): boolean {
    return isInboxEnabled();
  }
}
