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
// that reverse-proxies Gist, INAPP-15397), else the env's default.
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

export function engineApiEndpoint(): string {
  const custom = Gist.config?.endpoints?.engine;
  return custom ? trimTrailingSlash(custom) : settings.ENGINE_API_ENDPOINT[currentEnv()];
}

// The URL each message's iframe loads, without the page name.
export function rendererBaseUrl(): string {
  const custom = Gist.config?.endpoints?.renderer;
  return custom ? trimTrailingSlash(custom) : settings.GIST_VIEW_ENDPOINT[currentEnv()];
}

// The origin renderer events must come from. The default renderer URL
// redirects to code.gist.build, so the env's RENDERER_HOST stays the default; a
// custom renderer is served from its own origin.
export function rendererOrigin(): string {
  const custom = Gist.config?.endpoints?.renderer;
  if (custom) {
    try {
      return new URL(custom, window.location.href).origin;
    } catch {
      log(`Invalid renderer endpoint "${custom}", using the default renderer origin`);
    }
  }
  return settings.RENDERER_HOST[currentEnv()];
}
