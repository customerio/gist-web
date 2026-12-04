import {
  getKeyFromLocalStore,
  setKeyToLocalStore,
  clearKeyFromLocalStore,
} from '../utilities/local-storage';
import { log } from '../utilities/log';
import { v4 as uuidv4 } from 'uuid';
import Gist from '../gist';
import type { GistEnv } from '../types';

const inboxEnabledLocalStoreName = 'gist.web.inbox.enabled';
const userQueueUseSSELocalStoreName = 'gist.web.userQueueUseSSE';
const userQueueActiveSSEConnectionLocalStoreName = 'gist.web.activeSSEConnection';
const heartbeatSlop = 5;
let sseHeartbeat = 30;
let sdkId: string | undefined;

export interface Settings {
  RENDERER_HOST: Record<GistEnv, string>;
  ENGINE_API_ENDPOINT: Record<GistEnv, string>;
  GIST_QUEUE_API_ENDPOINT: Record<GistEnv, string>;
  GIST_QUEUE_REALTIME_API_ENDPOINT: Record<GistEnv, string>;
  GIST_VIEW_ENDPOINT: Record<GistEnv, string>;
  getSdkId: () => string;
  useSSE: () => boolean;
  setUseSSEFlag: (useSSE: boolean) => void;
  removeActiveSSEConnection: () => void;
  setActiveSSEConnection: () => void;
  hasActiveSSEConnection: () => unknown;
  isSSEConnectionManagedBySDK: () => boolean;
  getSSEHeartbeat: () => number;
  setSSEHeartbeat: (heartbeat: number) => void;
  inboxEnabled: () => boolean;
  setInboxEnabledFlag: (enabled: boolean) => void;
}

export const settings: Settings = {
  RENDERER_HOST: {
    prod: 'https://code.gist.build',
    dev: 'https://code.gist.build',
    local: 'http://localhost:9998',
  },
  ENGINE_API_ENDPOINT: {
    prod: 'https://engine.api.gist.build',
    dev: 'https://engine.api.dev.gist.build',
    local: 'http://engine.api.local.gist.build:82',
  },
  GIST_QUEUE_API_ENDPOINT: {
    prod: 'https://consumer.cloud.gist.build',
    dev: 'https://consumer.cloud.dev.gist.build',
    local: 'http://localhost:3010',
  },
  GIST_QUEUE_REALTIME_API_ENDPOINT: {
    prod: 'https://realtime.cloud.gist.build',
    dev: 'https://realtime.cloud.dev.gist.build',
    local: 'http://localhost:3009',
  },
  GIST_VIEW_ENDPOINT: {
    prod: 'https://renderer.gist.build/3.0',
    dev: 'https://renderer.gist.build/3.0',
    local: 'http://localhost:9998',
  },
  getSdkId(): string {
    if (!sdkId) {
      sdkId = uuidv4();
    }
    return sdkId as string;
  },
  useSSE(): boolean {
    return (getKeyFromLocalStore(userQueueUseSSELocalStoreName) ?? false) as boolean;
  },
  setUseSSEFlag(useSSE: boolean): void {
    setKeyToLocalStore(
      userQueueUseSSELocalStoreName,
      useSSE,
      new Date(new Date().getTime() + 60000)
    );
    log(`Set user uses SSE to "${useSSE}"`);
  },
  removeActiveSSEConnection(): void {
    clearKeyFromLocalStore(userQueueActiveSSEConnectionLocalStoreName);
  },
  setActiveSSEConnection(): void {
    setKeyToLocalStore(
      userQueueActiveSSEConnectionLocalStoreName,
      settings.getSdkId(),
      new Date(new Date().getTime() + settings.getSSEHeartbeat())
    );
  },
  hasActiveSSEConnection(): unknown {
    return getKeyFromLocalStore(userQueueActiveSSEConnectionLocalStoreName) ?? false;
  },
  isSSEConnectionManagedBySDK(): boolean {
    return getKeyFromLocalStore(userQueueActiveSSEConnectionLocalStoreName) === settings.getSdkId();
  },
  getSSEHeartbeat(): number {
    return (sseHeartbeat + heartbeatSlop) * 1000;
  },
  setSSEHeartbeat(heartbeat: number): void {
    if (heartbeat && heartbeat > 0) {
      sseHeartbeat = heartbeat;
    }
  },
  inboxEnabled(): boolean {
    return (getKeyFromLocalStore(inboxEnabledLocalStoreName) ?? false) as boolean;
  },
  setInboxEnabledFlag(enabled: boolean): void {
    setKeyToLocalStore(
      inboxEnabledLocalStoreName,
      enabled,
      new Date(new Date().getTime() + 3600000)
    );
    log(`Set inbox enabled to "${enabled}"`);
  },
};

// The hosts the SDK calls: the setup's `endpoints` where it gives one (a site
// that sends in-app traffic through a reverse proxy), else the env's default.
function currentEnv(): GistEnv {
  return Gist.config?.env ?? 'prod';
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function queueApiEndpoint(): string {
  const custom = Gist.config?.endpoints?.queue;
  return custom ? trimTrailingSlash(custom) : settings.GIST_QUEUE_API_ENDPOINT[currentEnv()];
}

export function realtimeApiEndpoint(): string {
  const custom = Gist.config?.endpoints?.realtime;
  return custom
    ? trimTrailingSlash(custom)
    : settings.GIST_QUEUE_REALTIME_API_ENDPOINT[currentEnv()];
}

// The setup's renderer endpoint as an http(s) URL, resolved against the page's
// own address. The frame loads this URL and the SDK trusts its origin, so a
// <base> element can move neither. Any other value has no origin of its own: a
// relative renderer on a file:// page, for one, has the opaque origin "null",
// which every sandboxed frame shares.
function customRendererUrl(): URL | undefined {
  const custom = Gist.config?.endpoints?.renderer;
  if (!custom) {
    return undefined;
  }
  try {
    const url = new URL(custom, window.location.href);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return url;
    }
  } catch {
    // Unparseable, so not an http(s) URL.
  }
  return undefined;
}

// The renderer version this SDK was built for, such as /3.0: the path of the
// env's default renderer URL. Each renderer version takes its own protocol, so
// the SDK adds it to a custom renderer too, and a proxy forwards one route
// whatever version the SDK asks for.
function rendererVersionPath(): string {
  return trimTrailingSlash(new URL(settings.GIST_VIEW_ENDPOINT[currentEnv()]).pathname);
}

// The URL each message's iframe loads, without the page name. A custom renderer
// is the proxy's route to the renderer, and the SDK adds the version. One that
// isn't an http(s) URL stays unresolved, and setup warns of it.
export function rendererBaseUrl(): string {
  const custom = Gist.config?.endpoints?.renderer;
  if (!custom) {
    return settings.GIST_VIEW_ENDPOINT[currentEnv()];
  }
  return trimTrailingSlash(customRendererUrl()?.href ?? custom) + rendererVersionPath();
}

// The origin renderer events must come from. The default renderer URL
// redirects to code.gist.build, so the env's RENDERER_HOST stays the default; a
// custom renderer is served from its own origin. A custom renderer that isn't an
// http(s) URL also leaves the default, so the SDK trusts none of the frames it
// loads, and setup warns of that.
export function rendererOrigin(): string {
  return customRendererUrl()?.origin ?? settings.RENDERER_HOST[currentEnv()];
}

// Renderer endpoints that would fail quietly or expose the page, checked once
// during setup. Message frames have no sandbox, so a renderer on the page's own
// origin gives message content the page's cookies, storage and DOM. That still
// works, so setup only warns.
export function warnOfRendererEndpointProblems(): void {
  const custom = Gist.config?.endpoints?.renderer;
  if (!custom) {
    return;
  }
  const url = customRendererUrl();
  if (!url) {
    console.warn(
      `Gist: endpoints.renderer "${custom}" doesn't resolve to an http(s) URL on this page, so the SDK can't trust its message frames, and modal, inline and tooltip messages won't show. ` +
        "Set it to the proxy's https URL."
    );
    return;
  }
  if (url.origin === window.location.origin) {
    console.warn(
      `Gist: endpoints.renderer is on this page's own origin (${window.location.origin}). ` +
        "Message frames have no sandbox, so message content can reach this page's cookies, storage and DOM. " +
        'Give the proxy a subdomain of its own.'
    );
  }
  // A renderer copied from a frame's address carries the version, which the SDK
  // adds again.
  const version = rendererVersionPath();
  if (version && trimTrailingSlash(url.pathname).endsWith(version)) {
    console.warn(
      `Gist: endpoints.renderer ends with ${version}, the renderer version this SDK adds itself, so message frames load ${version}${version}/index.html and no message shows. ` +
        'Give the proxy\'s renderer route without the version, such as "https://cio.example.com/renderer".'
    );
  }
}

let warnedOfFrameOnAnotherOrigin = false;

// A custom renderer's frame that reports from another origin usually got there
// through the renderer's redirect, which the proxy passed through to the
// browser. gist-web ignores that frame, so its message never shows and nothing
// errors. Say so, once per page load. Setup has already reported a custom
// renderer without an http(s) origin.
export function warnOfFrameOnAnotherOrigin(origin: string): void {
  const expected = customRendererUrl()?.origin;
  if (warnedOfFrameOnAnotherOrigin || !expected) {
    return;
  }
  warnedOfFrameOnAnotherOrigin = true;
  console.warn(
    `Gist: ignored a message frame on ${origin} because endpoints.renderer is on ${expected}, so its message won't show. ` +
      "A proxy that serves the renderer has to keep the frame on its own host by rewriting the renderer's redirect onto the proxy."
  );
}
