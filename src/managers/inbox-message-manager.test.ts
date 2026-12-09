import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  updateInboxMessagesLocalStore,
  getInboxMessagesFromLocalStore,
  getInboxMessagesByTopic,
  updateInboxMessageOpenState,
  removeInboxMessage,
  publishInboxMessages,
  type InboxMessage,
} from './inbox-message-manager';
import { setKeyToLocalStore, getKeyFromLocalStore } from '../utilities/local-storage';
import { getHashedUserToken, getUserToken } from './user-manager';
import Gist from '../gist';
import { logUserMessageView } from '../services/log-service';
import { updateMessage } from '../services/message-service';

vi.mock('../utilities/log', () => ({ log: vi.fn() }));
vi.mock('../utilities/local-storage', () => ({
  setKeyToLocalStore: vi.fn(),
  getKeyFromLocalStore: vi.fn(() => null),
}));
vi.mock('./user-manager', () => ({
  getHashedUserToken: vi.fn(() => Promise.resolve('hashed-token')),
  getUserToken: vi.fn(() => 'user'),
}));
vi.mock('../gist', () => ({
  default: {
    events: { dispatch: vi.fn() },
  },
}));
vi.mock('../services/log-service', () => ({
  logUserMessageView: vi.fn(),
}));
vi.mock('../services/message-service', () => ({
  updateMessage: vi.fn(),
}));

describe('inbox-message-manager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getHashedUserToken).mockResolvedValue('hashed-token');
    vi.mocked(getUserToken).mockReturnValue('user');
  });

  // The user changes to user-b while the cache key is being worked out.
  function switchUserDuringKeyLookup() {
    vi.mocked(getHashedUserToken).mockImplementation(async () => {
      vi.mocked(getUserToken).mockReturnValue('user-b');
      return 'hashed-token';
    });
  }

  it('updateInboxMessagesLocalStore stores messages and dispatches messageInboxUpdated event', async () => {
    const messages: InboxMessage[] = [{ messageId: 'm1', queueId: 'q1', topics: ['news'] }];
    vi.mocked(getKeyFromLocalStore).mockReturnValue(messages);
    await updateInboxMessagesLocalStore(messages);

    expect(setKeyToLocalStore).toHaveBeenCalledWith(
      'gist.web.inbox.messages.hashed-token',
      messages,
      expect.any(Date)
    );
    expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', messages);
  });

  it('updateInboxMessagesLocalStore tells listeners only about unexpired messages', async () => {
    const pastDate = new Date(Date.now() - 60000).toISOString();
    const messages: InboxMessage[] = [
      { messageId: 'm1', queueId: 'q1', expiry: pastDate },
      { messageId: 'm2', queueId: 'q2' },
    ];
    vi.mocked(getKeyFromLocalStore).mockReturnValue(messages);

    await updateInboxMessagesLocalStore(messages);

    expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', [
      { messageId: 'm2', queueId: 'q2' },
    ]);
  });

  it("updateInboxMessagesLocalStore keeps the fetched user's inbox but tells nobody when the user changes meanwhile", async () => {
    switchUserDuringKeyLookup();
    const messages: InboxMessage[] = [{ messageId: 'm1', queueId: 'q1' }];

    await updateInboxMessagesLocalStore(messages);

    expect(setKeyToLocalStore).toHaveBeenCalledWith(
      'gist.web.inbox.messages.hashed-token',
      messages,
      expect.any(Date)
    );
    expect(Gist.events.dispatch).not.toHaveBeenCalled();
  });

  it('updateInboxMessageOpenState tells nobody about the inbox when an action listener changes the user', async () => {
    vi.mocked(updateMessage).mockResolvedValue({ status: 200 } as never);
    vi.mocked(getKeyFromLocalStore).mockReturnValue([{ messageId: 'm1', queueId: 'q1' }]);
    vi.mocked(Gist.events.dispatch).mockImplementationOnce(() => {
      vi.mocked(getUserToken).mockReturnValue('user-b');
    });

    await updateInboxMessageOpenState('q1', true);

    expect(Gist.events.dispatch).not.toHaveBeenCalledWith('messageInboxUpdated', expect.anything());
  });

  it('getInboxMessagesFromLocalStore filters out expired messages', async () => {
    const pastDate = new Date(Date.now() - 60000).toISOString();
    const futureDate = new Date(Date.now() + 60000).toISOString();
    const stored: InboxMessage[] = [
      { messageId: 'm1', queueId: 'q1', expiry: pastDate },
      { messageId: 'm2', queueId: 'q2', expiry: futureDate },
    ];
    vi.mocked(getKeyFromLocalStore).mockReturnValue(stored);

    const result = await getInboxMessagesFromLocalStore();

    expect(result).toHaveLength(1);
    expect(result[0].messageId).toBe('m2');
  });

  it('getInboxMessagesByTopic returns messages matching the topic', async () => {
    const stored: InboxMessage[] = [
      { messageId: 'm1', queueId: 'q1', topics: ['news', 'updates'] },
      { messageId: 'm2', queueId: 'q2', topics: ['news'] },
      { messageId: 'm3', queueId: 'q3', topics: ['alerts'] },
    ];
    vi.mocked(getKeyFromLocalStore).mockReturnValue(stored);

    const result = await getInboxMessagesByTopic('news');

    expect(result).toHaveLength(2);
    expect(result.map((m) => m.messageId)).toEqual(['m1', 'm2']);
  });

  it('getInboxMessagesByTopic returns all messages when topic is null', async () => {
    const stored: InboxMessage[] = [
      { messageId: 'm1', queueId: 'q1', topics: ['news'] },
      { messageId: 'm2', queueId: 'q2', topics: [] },
    ];
    vi.mocked(getKeyFromLocalStore).mockReturnValue(stored);

    const result = await getInboxMessagesByTopic(null);

    expect(result).toHaveLength(2);
  });

  it('getInboxMessagesByTopic("default") returns messages with no topics', async () => {
    const stored: InboxMessage[] = [
      { messageId: 'm1', queueId: 'q1' },
      { messageId: 'm2', queueId: 'q2', topics: [] },
      { messageId: 'm3', queueId: 'q3', topics: ['news'] },
    ];
    vi.mocked(getKeyFromLocalStore).mockReturnValue(stored);

    const result = await getInboxMessagesByTopic('default');

    expect(result).toHaveLength(2);
    expect(result.map((m) => m.messageId)).toEqual(['m1', 'm2']);
  });

  it('updateInboxMessageOpenState sends PATCH request and updates local store', async () => {
    vi.mocked(updateMessage).mockResolvedValue({ status: 200 } as never);
    const stored: InboxMessage[] = [{ messageId: 'm1', queueId: 'q1', opened: false }];
    const updated: InboxMessage[] = [{ messageId: 'm1', queueId: 'q1', opened: true }];
    vi.mocked(getKeyFromLocalStore).mockReturnValueOnce(stored);

    await updateInboxMessageOpenState('q1', true);

    expect(updateMessage).toHaveBeenCalledWith('q1', { opened: true });
    expect(setKeyToLocalStore).toHaveBeenCalledWith(
      'gist.web.inbox.messages.hashed-token',
      [{ messageId: 'm1', queueId: 'q1', opened: true }],
      expect.any(Date)
    );
    expect(Gist.events.dispatch).toHaveBeenCalledWith('inboxMessageAction', {
      message: expect.objectContaining({ queueId: 'q1', opened: true }),
      action: 'opened',
    });
    expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', updated);
  });

  it('updateInboxMessageOpenState throws on API failure', async () => {
    vi.mocked(updateMessage).mockResolvedValue({ status: 500 } as never);

    await expect(updateInboxMessageOpenState('q1', true)).rejects.toThrow(
      'Failed to mark inbox message opened: 500'
    );
  });

  it('removeInboxMessage logs view, removes from store, dispatches dismissed and updated events', async () => {
    vi.mocked(logUserMessageView).mockResolvedValue({ status: 200 } as never);
    const stored: InboxMessage[] = [
      { messageId: 'm1', queueId: 'q1' },
      { messageId: 'm2', queueId: 'q2' },
    ];
    const afterRemove: InboxMessage[] = [{ messageId: 'm2', queueId: 'q2' }];
    vi.mocked(getKeyFromLocalStore).mockReturnValueOnce(stored);

    await removeInboxMessage('q1');

    expect(logUserMessageView).toHaveBeenCalledWith('q1');
    expect(setKeyToLocalStore).toHaveBeenCalledWith(
      'gist.web.inbox.messages.hashed-token',
      [{ messageId: 'm2', queueId: 'q2' }],
      expect.any(Date)
    );
    expect(Gist.events.dispatch).toHaveBeenCalledWith('inboxMessageAction', {
      message: { messageId: 'm1', queueId: 'q1' },
      action: 'dismissed',
    });
    expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', afterRemove);
  });

  it('removeInboxMessage removes from store even when API fails', async () => {
    vi.mocked(logUserMessageView).mockResolvedValue({ status: 404 } as never);
    const stored: InboxMessage[] = [{ messageId: 'm1', queueId: 'q1' }];
    vi.mocked(getKeyFromLocalStore).mockReturnValueOnce(stored);

    await removeInboxMessage('q1');

    expect(setKeyToLocalStore).toHaveBeenCalledWith(
      'gist.web.inbox.messages.hashed-token',
      [],
      expect.any(Date)
    );
    expect(Gist.events.dispatch).toHaveBeenCalledWith('inboxMessageAction', {
      message: { messageId: 'm1', queueId: 'q1' },
      action: 'dismissed',
    });
    expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', []);
  });

  describe('while other inbox writes or a change of user happen', () => {
    // A store that keeps what's written, so overlapping writes show up.
    let store: Map<string, unknown>;

    beforeEach(() => {
      store = new Map();
      vi.mocked(getKeyFromLocalStore).mockImplementation((key) => store.get(key) ?? null);
      vi.mocked(setKeyToLocalStore).mockImplementation((key, value) => {
        store.set(key, value);
      });
    });

    function storedOpenState(key: string): Record<string, boolean | undefined> {
      const messages = (store.get(key) as InboxMessage[] | undefined) ?? [];
      return Object.fromEntries(messages.map((message) => [message.queueId, message.opened]));
    }

    it('keeps both messages opened when two opens finish together', async () => {
      store.set('gist.web.inbox.messages.hashed-token', [
        { messageId: 'm1', queueId: 'q1', opened: false },
        { messageId: 'm2', queueId: 'q2', opened: false },
      ]);
      vi.mocked(updateMessage).mockResolvedValue({ status: 200 } as never);

      await Promise.all([
        updateInboxMessageOpenState('q1', true),
        updateInboxMessageOpenState('q2', true),
      ]);

      expect(storedOpenState('gist.web.inbox.messages.hashed-token')).toEqual({
        q1: true,
        q2: true,
      });
    });

    it('keeps an open when a removal finishes alongside it', async () => {
      store.set('gist.web.inbox.messages.hashed-token', [
        { messageId: 'm1', queueId: 'q1', opened: false },
        { messageId: 'm2', queueId: 'q2', opened: false },
      ]);
      vi.mocked(updateMessage).mockResolvedValue({ status: 200 } as never);
      vi.mocked(logUserMessageView).mockResolvedValue({ status: 200 } as never);

      await Promise.all([updateInboxMessageOpenState('q1', true), removeInboxMessage('q2')]);

      expect(storedOpenState('gist.web.inbox.messages.hashed-token')).toEqual({ q1: true });
    });

    it("leaves both users' lists alone when the user changes while the open is out", async () => {
      store.set('gist.web.inbox.messages.token-a', [
        { messageId: 'a1', queueId: 'qa', opened: false },
      ]);
      store.set('gist.web.inbox.messages.token-b', [
        { messageId: 'b1', queueId: 'qb', opened: false },
      ]);
      vi.mocked(getUserToken).mockReturnValue('user-a');
      vi.mocked(getHashedUserToken).mockResolvedValue('token-a');
      vi.mocked(updateMessage).mockImplementation(async () => {
        vi.mocked(getUserToken).mockReturnValue('user-b');
        vi.mocked(getHashedUserToken).mockResolvedValue('token-b');
        return { status: 200 } as never;
      });

      await updateInboxMessageOpenState('qa', true);

      expect(store.get('gist.web.inbox.messages.token-a')).toEqual([
        { messageId: 'a1', queueId: 'qa', opened: false },
      ]);
      expect(store.get('gist.web.inbox.messages.token-b')).toEqual([
        { messageId: 'b1', queueId: 'qb', opened: false },
      ]);
      expect(Gist.events.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('publishInboxMessages', () => {
    it("tells listeners about the current user's list", async () => {
      const stored: InboxMessage[] = [{ messageId: 'm1', queueId: 'q1' }];
      vi.mocked(getKeyFromLocalStore).mockReturnValue(stored);

      await publishInboxMessages();

      expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', stored);
    });

    it('tells listeners nothing when the user changes again while it looks', async () => {
      switchUserDuringKeyLookup();

      await publishInboxMessages();

      expect(Gist.events.dispatch).not.toHaveBeenCalled();
    });

    it('tells listeners the inbox is empty when nobody is signed in', async () => {
      vi.mocked(getUserToken).mockReturnValue(null);
      vi.mocked(getHashedUserToken).mockResolvedValue(null as never);

      await publishInboxMessages();

      expect(Gist.events.dispatch).toHaveBeenCalledWith('messageInboxUpdated', []);
    });
  });
});
