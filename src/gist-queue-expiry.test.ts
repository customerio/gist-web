import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type GistClass from './gist';

// How long gist-web keeps the queue it stores, end to end through the public
// API: the real queue loop, storage, managers and services, with only fetch and
// the clock faked.

const QUEUE_PATH = '/api/v4/users';
const JSON_TYPE = { 'content-type': 'application/json' };
const MINUTE = 60_000;

const MESSAGE = {
  messageId: 'message-1',
  queueId: 'queue-1',
  priority: 1,
  properties: { gist: { position: 'center' } },
};
const BROADCAST = {
  messageId: 'broadcast-1',
  queueId: 'broadcast-queue-1',
  priority: 2,
  properties: { gist: { broadcast: { frequency: { count: 0, delay: 0 } } } },
};
const INBOX_MESSAGE = { messageId: 'inbox-1', queueId: 'inbox-queue-1', opened: false };

const EVERYTHING = {
  inApp: ['queue-1'],
  broadcasts: ['broadcast-queue-1'],
  inbox: ['inbox-queue-1'],
};
const NOTHING = { inApp: [], broadcasts: [], inbox: [] };

let Gist: typeof GistClass;
let fetchMock: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;
let queueAnswers: (() => Response)[];

function pollingHeaders(intervalSeconds: number): Record<string, string> {
  return { 'x-gist-queue-polling-interval': String(intervalSeconds), 'x-cio-use-sse': 'False' };
}

// The whole queue, with the next fetch asked for `intervalSeconds` out.
function queue(intervalSeconds: number): () => Response {
  return () =>
    new Response(
      JSON.stringify({ inAppMessages: [MESSAGE, BROADCAST], inboxMessages: [INBOX_MESSAGE] }),
      { status: 200, headers: { ...JSON_TYPE, ...pollingHeaders(intervalSeconds) } }
    );
}

// What Gist answers while its read flag holds this browser: no body and no
// content type.
function notModified(intervalSeconds: number): () => Response {
  return () => new Response(null, { status: 304, headers: pollingHeaders(intervalSeconds) });
}

const queueCalls = () => fetchMock.mock.calls.filter(([url]) => url.includes(QUEUE_PATH));

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

// The user queue, broadcasts and inbox gist-web holds for the visitor, read the
// way the queue loop and getInboxMessages() read them.
async function storedQueueIds(): Promise<Record<'inApp' | 'broadcasts' | 'inbox', string[]>> {
  const { getMessagesFromLocalStore } = await import('./managers/message-user-queue-manager');
  const { getEligibleBroadcasts } = await import('./managers/message-broadcast-manager');
  const queueIds = (messages: { queueId?: string }[]) =>
    messages.map((message) => message.queueId ?? '');
  return {
    inApp: queueIds(await getMessagesFromLocalStore()),
    broadcasts: queueIds(await getEligibleBroadcasts()),
    inbox: queueIds(await Gist.getInboxMessages()),
  };
}

describe('the stored queue, end to end', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '';
    queueAnswers = [];
    // Queue fetches answer after 50 ms of fake time, with a 304 once the queued
    // answers run out. Other calls answer at once.
    fetchMock = vi.fn((url: string) => {
      if (!url.includes(QUEUE_PATH)) {
        return Promise.resolve(new Response('{}', { status: 200, headers: JSON_TYPE }));
      }
      const next = queueAnswers.shift() ?? notModified(600);
      return new Promise<Response>((resolve) => setTimeout(() => resolve(next()), 50));
    });
    vi.stubGlobal('fetch', fetchMock);
    Gist = (await import('./gist')).default;
    // The site identified the visitor with its own user id, as Data Pipelines JS does.
    const { setKeyToLocalStore } = await import('./utilities/local-storage');
    setKeyToLocalStore('gist.web.userToken', 'user-1');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps the queue, broadcasts and inbox past the hour while every fetch gets a 304', async () => {
    // Gist sends the queue once, then answers 304 to a fetch every 10 minutes.
    queueAnswers.push(queue(600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);
    expect(await storedQueueIds()).toEqual(EVERYTHING);

    await advance(70 * MINUTE);

    // One 200 and six 304s, the last at about 60 minutes.
    expect(queueCalls()).toHaveLength(7);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('leaves a copy that lapsed before a 304 empty until the next 200', async () => {
    // Gist asks for each fetch 65 minutes out, past the stored copy's hour.
    queueAnswers.push(queue(65 * 60), notModified(65 * 60), queue(600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);
    expect(await storedQueueIds()).toEqual(EVERYTHING);

    await advance(66 * MINUTE);
    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(NOTHING);

    await advance(65 * MINUTE);
    expect(queueCalls()).toHaveLength(3);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });
});
