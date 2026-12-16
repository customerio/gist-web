import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { pullMessagesFromQueue, stopSSEListener } from './queue-manager';
import {
  getInboxMessagesFromLocalStore,
  updateInboxMessagesLocalStore,
} from './inbox-message-manager';
import { getMessagesFromLocalStore, updateQueueLocalStore } from './message-user-queue-manager';
import { getEligibleBroadcasts, updateBroadcastsLocalStore } from './message-broadcast-manager';
import { getUserQueue, getQueueSSEEndpoint } from '../services/queue-service';
import { settings } from '../services/settings';
import type { GistMessage } from '../types';

vi.mock('../utilities/log', () => ({ log: vi.fn() }));
vi.mock('./user-manager', () => ({
  getUserToken: vi.fn(() => 'test-token'),
  getHashedUserToken: vi.fn(() => Promise.resolve('hashed-token')),
  isUsingGuestUserToken: vi.fn(() => false),
  isAnonymousUser: vi.fn(() => false),
  getUserJwt: vi.fn(() => null),
  storeUserJwt: vi.fn(),
  clearUserJwt: vi.fn(),
}));
vi.mock('../services/queue-service', () => ({
  getUserQueue: vi.fn(),
  getQueueSSEEndpoint: vi.fn(() => null),
  getPollingIntervalSeconds: vi.fn(() => 10),
  userQueueNextPullCheckLocalStoreName: 'gist.web.userQueueNextPullCheck',
}));
vi.mock('../services/log-service', () => ({ logUserMessageView: vi.fn() }));
vi.mock('../services/message-service', () => ({ updateMessage: vi.fn() }));
vi.mock('./message-manager', () => ({
  showMessage: vi.fn(() => Promise.resolve(null)),
  embedMessage: vi.fn(() => null),
  resetMessage: vi.fn(),
}));
vi.mock('../services/settings', () => ({
  settings: {
    hasActiveSSEConnection: vi.fn(() => false),
    isSSEConnectionManagedBySDK: vi.fn(() => false),
    useSSE: vi.fn(() => false),
    setActiveSSEConnection: vi.fn(),
    removeActiveSSEConnection: vi.fn(),
    setUseSSEFlag: vi.fn(),
    setSSEHeartbeat: vi.fn(),
    getSSEHeartbeat: vi.fn(() => 30),
  },
}));
vi.mock('../utilities/dom', () => ({
  findElement: vi.fn(() => null),
  waitForElement: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../gist', () => ({
  default: {
    currentRoute: null,
    routeInitialized: true,
    isDocumentVisible: true,
    currentMessages: [],
    overlayInstanceId: null,
    config: {},
    messageError: vi.fn(),
    events: { dispatch: vi.fn() },
  },
}));

const minutes = (count: number): number => count * 60 * 1000;

const inboxMessage = { messageId: 'inbox-1', queueId: 'inbox-queue-1' };
const userMessage: GistMessage = { messageId: 'user-1', queueId: 'user-queue-1' };
const broadcast: GistMessage = {
  messageId: 'broadcast-1',
  queueId: 'broadcast-queue-1',
  properties: { gist: { broadcast: { frequency: { count: 0, delay: 0 } } } },
};

async function storeQueueResponse(): Promise<void> {
  await updateInboxMessagesLocalStore([inboxMessage]);
  await updateQueueLocalStore([userMessage, broadcast]);
  await updateBroadcastsLocalStore([userMessage, broadcast]);
}

async function expectStoredQueueResponse(): Promise<void> {
  expect(await getInboxMessagesFromLocalStore()).toEqual([inboxMessage]);
  expect(await getMessagesFromLocalStore()).toEqual([userMessage]);
  expect(await getEligibleBroadcasts()).toEqual([broadcast]);
}

describe('queue local stores while the server reports no change', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    stopSSEListener();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('keeps the stored messages past their original expiry after a 304', async () => {
    await storeQueueResponse();
    vi.advanceTimersByTime(minutes(50));
    vi.mocked(getUserQueue).mockResolvedValue({ status: 304 } as never);

    await pullMessagesFromQueue();
    vi.advanceTimersByTime(minutes(20));

    await expectStoredQueueResponse();
  });

  it('stores nothing after a 304 when no messages were stored', async () => {
    vi.mocked(getUserQueue).mockResolvedValue({ status: 304 } as never);

    await pullMessagesFromQueue();

    expect(localStorage.length).toBe(0);
  });

  it('fetches the queue in full after a 304 when no messages were stored', async () => {
    vi.mocked(getUserQueue).mockImplementation(async (hasLocalCopy = true) =>
      hasLocalCopy
        ? ({ status: 304 } as never)
        : ({
            status: 200,
            data: { inAppMessages: [userMessage, broadcast], inboxMessages: [inboxMessage] },
          } as never)
    );

    await pullMessagesFromQueue();
    await vi.runAllTimersAsync();

    await expectStoredQueueResponse();
  });

  it('makes no second request after a 304 when the messages are stored', async () => {
    await storeQueueResponse();
    vi.mocked(getUserQueue).mockResolvedValue({ status: 304 } as never);

    await pullMessagesFromQueue();

    expect(getUserQueue).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored messages past their original expiry after an SSE heartbeat', async () => {
    const listeners = new Map<string, () => Promise<void>>();
    vi.stubGlobal(
      'EventSource',
      class {
        close = vi.fn();
        addEventListener(name: string, listener: () => Promise<void>): void {
          listeners.set(name, listener);
        }
      }
    );
    vi.mocked(getQueueSSEEndpoint).mockReturnValue('https://sse.test/');
    vi.mocked(settings.useSSE).mockReturnValue(true);
    await storeQueueResponse();
    await pullMessagesFromQueue();
    vi.advanceTimersByTime(minutes(50));

    await listeners.get('heartbeat')!();
    vi.advanceTimersByTime(minutes(20));

    await expectStoredQueueResponse();
  });
});
