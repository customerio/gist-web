import { createHash } from 'node:crypto';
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
const NEW_MESSAGE = { ...MESSAGE, messageId: 'message-2', queueId: 'queue-2' };
const NEW_BROADCAST = { ...BROADCAST, messageId: 'broadcast-2', queueId: 'broadcast-queue-2' };
const INBOX_MESSAGE = { messageId: 'inbox-1', queueId: 'inbox-queue-1', opened: false };
const PERSISTENT_MESSAGE = {
  ...MESSAGE,
  properties: { gist: { position: 'center', persistent: true } },
};

const EVERYTHING = {
  inApp: ['queue-1'],
  broadcasts: ['broadcast-queue-1'],
  inbox: ['inbox-queue-1'],
};
const NOTHING = { inApp: [], broadcasts: [], inbox: [] };

// How Gist answers a queue fetch, and after how many milliseconds (50 if unset).
type Answer = (() => Response) & { latencyMs?: number };

let Gist: typeof GistClass;
let fetchMock: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;
let queueAnswers: Answer[];

function slow(answer: () => Response, latencyMs: number): Answer {
  return Object.assign(() => answer(), { latencyMs });
}

function pollingHeaders(intervalSeconds: number, useSse: boolean): Record<string, string> {
  return {
    'x-gist-queue-polling-interval': String(intervalSeconds),
    'x-cio-use-sse': useSse ? 'True' : 'False',
  };
}

// The whole queue, with the next fetch asked for `intervalSeconds` out.
function queue(
  intervalSeconds: number,
  useSse = false,
  inboxMessages: unknown[] = [INBOX_MESSAGE]
): () => Response {
  return () =>
    new Response(JSON.stringify({ inAppMessages: [MESSAGE, BROADCAST], inboxMessages }), {
      status: 200,
      headers: { ...JSON_TYPE, ...pollingHeaders(intervalSeconds, useSse) },
    });
}

// A user queue holding only `inAppMessages`.
function queueOf(inAppMessages: unknown[], intervalSeconds: number): () => Response {
  return () =>
    new Response(JSON.stringify({ inAppMessages, inboxMessages: [] }), {
      status: 200,
      headers: { ...JSON_TYPE, ...pollingHeaders(intervalSeconds, false) },
    });
}

// What Gist answers while its read flag holds this browser: no body and no
// content type.
function notModified(intervalSeconds: number, useSse = false): () => Response {
  return () =>
    new Response(null, { status: 304, headers: pollingHeaders(intervalSeconds, useSse) });
}

// An SSE stream the test drives: it keeps the listeners gist-web adds and
// emits events on demand, until gist-web closes it.
class FakeEventSource {
  static opened: FakeEventSource[] = [];
  closed = false;
  private listeners = new Map<string, ((event: { data: string }) => unknown)[]>();

  constructor(readonly url: string) {
    FakeEventSource.opened.push(this);
  }

  addEventListener(type: string, listener: (event: { data: string }) => unknown): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data = '{}'): void {
    if (this.closed) return;
    for (const listener of this.listeners.get(type) ?? []) void listener({ data });
  }
}

const onScreen = () => Gist.currentMessages.map((message) => message.queueId);
const queueCalls = () => fetchMock.mock.calls.filter(([url]) => url.includes(QUEUE_PATH));

async function advance(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
}

// Sets gist-web up with Gist asking for SSE, and returns the stream it opens on
// the next tick. Gist answers the queue fetches with `answers`, in order.
async function setupOnSse(...answers: Answer[]): Promise<FakeEventSource> {
  vi.stubGlobal('EventSource', FakeEventSource);
  FakeEventSource.opened = [];
  queueAnswers.push(...answers);
  await Gist.setup({ siteId: 'site-1', env: 'prod' });
  await advance(1_100);
  return FakeEventSource.opened[0];
}

// The user token another tab stores when it signs someone else in.
async function signInElsewhere(userToken: string): Promise<void> {
  const { setKeyToLocalStore } = await import('./utilities/local-storage');
  setKeyToLocalStore('gist.web.userToken', userToken);
}

// What another tab's open stream leaves in storage.
async function streamOpenElsewhere(): Promise<void> {
  const { setKeyToLocalStore } = await import('./utilities/local-storage');
  setKeyToLocalStore('gist.web.activeSSEConnection', 'other-tab', new Date(Date.now() + 35_000));
  setKeyToLocalStore('gist.web.userQueueUseSSE', true, new Date(Date.now() + 60_000));
}

async function storedValue(key: string): Promise<unknown> {
  const { getKeyFromLocalStore } = await import('./utilities/local-storage');
  return getKeyFromLocalStore(key);
}

function sha256(data: BufferSource): ArrayBuffer {
  const digest = createHash('sha256')
    .update(data as Uint8Array)
    .digest();
  return Uint8Array.from(digest).buffer;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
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
    // WebCrypto hashes off-thread, which the fake clock doesn't wait for.
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (_algorithm, data) => sha256(data));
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
      const next: Answer = queueAnswers.shift() ?? notModified(600);
      return new Promise<Response>((resolve) =>
        setTimeout(() => resolve(next()), next.latencyMs ?? 50)
      );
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

  it('keeps the queue, broadcasts and inbox through two hours of 304s', async () => {
    // Gist sends the queue once, then answers 304 to a fetch every 10 minutes.
    queueAnswers.push(queue(600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);
    expect(await storedQueueIds()).toEqual(EVERYTHING);

    await advance(125 * MINUTE);

    // One 200 and twelve 304s. A copy kept only by the early 304s would have
    // lapsed by now.
    expect(queueCalls()).toHaveLength(13);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('keeps them past the hour on SSE heartbeats, with no fetch while the stream is up', async () => {
    // Gist answers the fetch at connect with a 304, which alone keeps the copy
    // for about 60 minutes.
    const stream = await setupOnSse(queue(600, true), notModified(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    for (let elapsed = 0; elapsed < 65 * MINUTE; elapsed += 30_000) {
      stream.emit('heartbeat');
      await advance(30_000);
    }

    expect(stream.closed).toBe(false);
    expect(FakeEventSource.opened).toHaveLength(1);
    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('fetches on the first heartbeat after a hidden tab skipped the fetch at connect', async () => {
    // While the stream was down, the inbox message was deleted on another device.
    const stream = await setupOnSse(queue(600, true), queue(600, true, []));
    Gist.isDocumentVisible = false;
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    stream.emit('heartbeat');
    await advance(100);
    expect(queueCalls()).toHaveLength(1);

    Gist.isDocumentVisible = true;
    stream.emit('heartbeat');
    await advance(100);

    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual({ ...EVERYTHING, inbox: [] });
  });

  it("doesn't count a fetch sent before the stream opened as the stream's catch-up", async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.opened = [];
    // The first fetch is still out when another tab's answer, carrying
    // x-cio-use-sse: True, turns SSE on, and this tab opens a stream before its
    // own answer lands.
    queueAnswers.push(slow(queue(600, true), 1_500));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(500);
    const { setKeyToLocalStore } = await import('./utilities/local-storage');
    setKeyToLocalStore('gist.web.userQueueUseSSE', true, new Date(Date.now() + 60_000));
    await advance(1_100);
    const [stream] = FakeEventSource.opened;
    expect(await storedQueueIds()).toEqual(EVERYTHING);

    // The stream connects in a hidden tab, so its own fetch is skipped, and its
    // heartbeats leave the copy to lapse.
    Gist.isDocumentVisible = false;
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    for (let elapsed = 0; elapsed < 65 * MINUTE; elapsed += 30_000) {
      stream.emit('heartbeat');
      await advance(30_000);
    }
    expect(queueCalls()).toHaveLength(1);
    expect(await storedQueueIds()).toEqual(NOTHING);

    Gist.isDocumentVisible = true;
    queueAnswers.push(queue(600, true));
    stream.emit('heartbeat');
    await advance(100);
    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('catches up on the next heartbeat when the stream connects while an older fetch is still out', async () => {
    vi.stubGlobal('EventSource', FakeEventSource);
    FakeEventSource.opened = [];
    queueAnswers.push(slow(queue(600, true), 1_500), notModified(600, true));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(500);
    const { setKeyToLocalStore } = await import('./utilities/local-storage');
    setKeyToLocalStore('gist.web.userQueueUseSSE', true, new Date(Date.now() + 60_000));
    await advance(600);
    // The stream connects while the first fetch is still out, so its own fetch
    // is dropped, and the first answer then schedules the next fetch 10 minutes out.
    const [stream] = FakeEventSource.opened;
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(500);
    expect(queueCalls()).toHaveLength(1);

    stream.emit('heartbeat');
    await advance(100);

    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('renews on heartbeats with no further fetch once a 200 at connect confirms the stream', async () => {
    const stream = await setupOnSse(queue(600, true), queue(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    // Past the 10 minutes the 200 scheduled the next fetch for, and past the
    // hour its copy would last without renewal.
    for (let elapsed = 0; elapsed < 65 * MINUTE; elapsed += 30_000) {
      stream.emit('heartbeat');
      await advance(30_000);
    }

    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('keeps fetching on the polling schedule when the 304 at connect finds a stored copy missing', async () => {
    // The inbox copy is gone when the stream connects, as when its key is
    // deleted, and Gist answers 304 until its read flag lapses.
    const stream = await setupOnSse(
      queue(600, true),
      notModified(600, true),
      notModified(600, true),
      queue(600, true)
    );
    localStorage.removeItem(`gist.web.inbox.messages.${await sha256Hex('user-1')}`);
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);
    expect((await storedQueueIds()).inbox).toEqual([]);

    for (let elapsed = 0; elapsed < 21 * MINUTE; elapsed += 30_000) {
      stream.emit('heartbeat');
      await advance(30_000);
    }

    // A fetch every 10 minutes: another 304, then the 200 that refills the inbox.
    expect(queueCalls()).toHaveLength(4);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('fetches on the polling schedule once a stored copy goes missing under a confirmed stream', async () => {
    const stream = await setupOnSse(queue(600, true), notModified(600, true), queue(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);
    localStorage.removeItem(`gist.web.inbox.messages.${await sha256Hex('user-1')}`);

    for (let elapsed = 0; elapsed < 11 * MINUTE; elapsed += 30_000) {
      stream.emit('heartbeat');
      await advance(30_000);
    }

    expect(queueCalls()).toHaveLength(3);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('closes the stream at its next heartbeat once another tab has signed someone else in, and leaves their stored copy to lapse', async () => {
    const stream = await setupOnSse(queue(600, true), notModified(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    // Another tab signs user-2 in and stores their inbox, which lapses in a minute.
    await signInElsewhere('user-2');
    const { setKeyToLocalStore } = await import('./utilities/local-storage');
    setKeyToLocalStore(
      `gist.web.inbox.messages.${await sha256Hex('user-2')}`,
      [INBOX_MESSAGE],
      new Date(Date.now() + MINUTE)
    );
    expect((await storedQueueIds()).inbox).toEqual(['inbox-queue-1']);
    stream.emit('heartbeat');
    await advance(30_000);

    // The heartbeat neither deletes nor renews their inbox, which lapses on time.
    expect(stream.closed).toBe(true);
    expect((await storedQueueIds()).inbox).toEqual(['inbox-queue-1']);
    await advance(90_000);
    expect(await storedQueueIds()).toEqual(NOTHING);
    expect(queueCalls()).toHaveLength(2);
  });

  it.each([
    ['messages', JSON.stringify([MESSAGE])],
    ['inbox_messages', JSON.stringify([INBOX_MESSAGE])],
  ])(
    'closes the stream at its next %s push once another tab has signed someone else in, and stores nothing for them',
    async (type, data) => {
      const stream = await setupOnSse(queue(600, true), notModified(600, true));
      stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
      await advance(100);

      await signInElsewhere('user-2');
      stream.emit(type, data);
      await advance(100);

      expect(stream.closed).toBe(true);
      // This tab held the shared stream, so it gives it up for the new user's.
      expect(await storedValue('gist.web.activeSSEConnection')).toBeNull();
      expect(await storedQueueIds()).toEqual(NOTHING);
    }
  );

  it('stores a push for the user it was checked for, when the user changes while it is being stored', async () => {
    const stream = await setupOnSse(queue(600, true), notModified(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);
    const { setKeyToLocalStore } = await import('./utilities/local-storage');

    stream.emit('messages', JSON.stringify([NEW_MESSAGE, NEW_BROADCAST]));
    // Someone else signs in before the push's stores have hashed their keys.
    setKeyToLocalStore('gist.web.userToken', 'user-2');
    await advance(100);
    expect(await storedQueueIds()).toEqual(NOTHING);

    setKeyToLocalStore('gist.web.userToken', 'user-1');
    expect(await storedQueueIds()).toEqual({
      inApp: ['queue-2'],
      broadcasts: ['broadcast-queue-2'],
      inbox: ['inbox-queue-1'],
    });
  });

  it('keeps a push that lands while a fetch is out, and takes the broadcasts from the answer', async () => {
    const stream = await setupOnSse(queue(600, true), slow(queue(600, true), 400));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    stream.emit('messages', JSON.stringify([NEW_MESSAGE]));
    stream.emit('inbox_messages', JSON.stringify([{ ...INBOX_MESSAGE, queueId: 'inbox-queue-2' }]));
    await advance(1_000);

    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual({
      inApp: ['queue-2'],
      broadcasts: ['broadcast-queue-1'],
      inbox: ['inbox-queue-2'],
    });
  });

  it('closes the stream when it connects after another tab has signed someone else in, without fetching', async () => {
    const stream = await setupOnSse(queue(600, true));
    await signInElsewhere('user-2');
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    expect(stream.closed).toBe(true);
    expect(queueCalls()).toHaveLength(1);
  });

  it("fetches the new user's queue on the next tick when the site switches users", async () => {
    // user-1's 200 schedules the next fetch 10 minutes out.
    queueAnswers.push(queue(600), queue(600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);

    await Gist.setUserToken('user-2');
    await advance(1_100);

    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(EVERYTHING);
  });

  it('keeps to the polling schedule when a guest is reset and stays the same guest', async () => {
    localStorage.clear();
    queueAnswers.push(queue(600));
    await Gist.setup({ siteId: 'site-1', env: 'prod', useAnonymousSession: true });
    await advance(100);

    // Data Pipelines JS does this on every page load of a visitor it can't name.
    await Gist.clearUserToken();
    await advance(5_000);

    expect(queueCalls()).toHaveLength(1);
  });

  it("stores nothing for a new user from the previous user's answer when they switch while the inbox loads", async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn() }));
    const answerQueue = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url) =>
      url.includes(QUEUE_PATH)
        ? answerQueue(url)
        : new Promise((resolve) =>
            setTimeout(() => resolve(new Response('{}', { status: 200, headers: JSON_TYPE })), 500)
          )
    );
    queueAnswers.push(() => {
      const response = queue(600)();
      response.headers.set('x-cio-inbox-enabled', 'true');
      return response;
    });
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(200);

    await Gist.setUserToken('user-2');
    await advance(5_000);

    expect(queueCalls()).toHaveLength(2);
    expect(await storedQueueIds()).toEqual(NOTHING);
  });

  it('keeps the stream when the site identifies the same user again', async () => {
    const stream = await setupOnSse(queue(600, true), notModified(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    // Data Pipelines JS identifies the visitor again on the next page load.
    await Gist.setUserToken('user-1');
    await advance(5_000);

    expect(stream.closed).toBe(false);
    expect(FakeEventSource.opened).toHaveLength(1);
    expect(queueCalls()).toHaveLength(2);
  });

  it("leaves another tab's stream alone when it closes for a change of user", async () => {
    const stream = await setupOnSse(queue(600, true), notModified(600, true));
    stream.emit('connected', JSON.stringify({ heartbeat: 30 }));
    await advance(100);

    // Another tab signs someone else in and opens a stream for them.
    await signInElsewhere('user-2');
    await streamOpenElsewhere();
    stream.emit('heartbeat');
    await advance(100);

    expect(stream.closed).toBe(true);
    expect(await storedValue('gist.web.activeSSEConnection')).toBe('other-tab');
    expect(await storedValue('gist.web.userQueueUseSSE')).toBe(true);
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

  it('shows a fetched message even when storing it takes longer than reading the queue back', async () => {
    const hashSlowly = async (_algorithm: AlgorithmIdentifier, data: BufferSource) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return sha256(data);
    };
    queueAnswers.push(() => {
      // The next two hashes are for the user queue and broadcasts this answer stores.
      vi.mocked(crypto.subtle.digest)
        .mockImplementationOnce(hashSlowly)
        .mockImplementationOnce(hashSlowly);
      return queueOf([MESSAGE], 600)();
    });
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);

    expect(onScreen()).toEqual(['queue-1']);
  });

  it('takes down a persistent message on screen once Gist answers without it', async () => {
    // The message is canceled between the 304 and the last fetch.
    queueAnswers.push(queueOf([PERSISTENT_MESSAGE], 600), notModified(600), queueOf([], 600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    const dismissed = vi.fn();
    Gist.events.on('messageDismissed', dismissed);
    await advance(100);
    expect(onScreen()).toEqual(['queue-1']);

    await advance(11 * MINUTE);
    expect(queueCalls()).toHaveLength(2);
    expect(onScreen()).toEqual(['queue-1']);

    await advance(11 * MINUTE);
    expect(queueCalls()).toHaveLength(3);
    expect(onScreen()).toEqual([]);
    expect(document.querySelector('#gist-embed-message')).toBeNull();
    // Gist already dropped the message, so the site hears of no dismissal and
    // Gist of no view.
    expect(dismissed).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/api/v1/logs/'))).toBe(false);
  });

  it('takes down a persistent message dismissed in another tab when the visitor returns to this one', async () => {
    queueAnswers.push(queueOf([PERSISTENT_MESSAGE], 600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);
    expect(onScreen()).toEqual(['queue-1']);

    // What the other tab's dismissal leaves in storage; the stored queue still
    // lists the message until the next answer from Gist.
    const { setKeyToLocalStore } = await import('./utilities/local-storage');
    setKeyToLocalStore(`gist.web.message.user.${await sha256Hex('user-1')}.seen`, ['queue-1']);
    document.dispatchEvent(new Event('visibilitychange'));
    await advance(400);

    expect(onScreen()).toEqual([]);
    expect(queueCalls()).toHaveLength(1);
  });

  it('leaves a persistent message on screen when a 304 finds the stored queue lapsed', async () => {
    // Gist asks for each fetch 65 minutes out, past the stored copy's hour.
    queueAnswers.push(queueOf([PERSISTENT_MESSAGE], 65 * 60), notModified(65 * 60));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);
    expect(onScreen()).toEqual(['queue-1']);

    await advance(66 * MINUTE);

    expect(queueCalls()).toHaveLength(2);
    expect((await storedQueueIds()).inApp).toEqual([]);
    expect(onScreen()).toEqual(['queue-1']);
  });

  it('leaves a message that is not persistent on screen, since showing it takes it off the queue', async () => {
    queueAnswers.push(queueOf([MESSAGE], 600), queueOf([], 600));
    await Gist.setup({ siteId: 'site-1', env: 'prod' });
    await advance(100);
    expect(onScreen()).toEqual(['queue-1']);

    await advance(11 * MINUTE);

    expect(queueCalls()).toHaveLength(2);
    expect(onScreen()).toEqual(['queue-1']);
  });

  it("leaves a preview's persistent message on screen when the preview's queue no longer holds it", async () => {
    window.history.replaceState({}, '', '/?cioPreviewId=preview-1');
    queueAnswers.push(queueOf([PERSISTENT_MESSAGE], 600), queueOf([], 600));
    try {
      await Gist.setup({ siteId: 'site-1', env: 'prod' });
      await advance(100);
      expect(onScreen()).toEqual(['queue-1']);

      await advance(11 * MINUTE);

      expect(queueCalls()).toHaveLength(2);
      expect(onScreen()).toEqual(['queue-1']);
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });
});
