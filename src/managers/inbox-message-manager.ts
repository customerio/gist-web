import Gist from '../gist';
import { getKeyFromLocalStore, setKeyToLocalStore } from '../utilities/local-storage';
import { getHashedUserToken, getUserToken } from './user-manager';
import { log } from '../utilities/log';
import { logUserMessageView } from '../services/log-service';
import { updateMessage } from '../services/message-service';
import type { MessageProperties } from '../types';

export interface InboxMessage {
  messageId: string;
  queueId?: string;
  opened?: boolean;
  expiry?: string;
  priority?: number;
  sentAt?: string;
  topics?: string[];
  properties?: MessageProperties;
  [key: string]: unknown;
}

const messageInboxUpdatedEventName = 'messageInboxUpdated';
const inboxMessageEventName = 'inboxMessageAction';
const inboxMessagesLocalStoreName = 'gist.web.inbox.messages';
const inboxMessagesLocalStoreCacheInMinutes = 60;

export async function updateInboxMessagesLocalStore(messages: InboxMessage[]): Promise<void> {
  const store = await getInboxStore();
  if (!store.name) return;

  const expiryDate = new Date();
  expiryDate.setMinutes(expiryDate.getMinutes() + inboxMessagesLocalStoreCacheInMinutes);

  setKeyToLocalStore(store.name, messages, expiryDate);

  if (store.isCurrent()) {
    Gist.events.dispatch(messageInboxUpdatedEventName, readInboxMessages(store.name));
  }
}

export async function getInboxMessagesFromLocalStore(): Promise<InboxMessage[]> {
  const inboxLocalStoreName = await getInboxMessagesLocalStoreName();
  if (!inboxLocalStoreName) return [];
  return readInboxMessages(inboxLocalStoreName);
}

/** Tells inbox listeners nobody is signed in, before anything can sign someone in. */
export function publishSignedOutInbox(): void {
  Gist.events.dispatch(messageInboxUpdatedEventName, []);
}

/**
 * Tells inbox listeners what the current user's inbox holds. Called when the user
 * changes, so a badge stops showing the previous user's count (0 after a reset)
 * without waiting for the next queue fetch.
 */
export async function publishInboxMessages(): Promise<void> {
  const store = await getInboxStore();
  // Another change of user while this one was looked up publishes its own inbox.
  if (!store.isCurrent()) return;
  Gist.events.dispatch(
    messageInboxUpdatedEventName,
    store.name ? readInboxMessages(store.name) : []
  );
}

export async function getInboxMessagesByTopic(topic: string | null): Promise<InboxMessage[]> {
  const messages = await getInboxMessagesFromLocalStore();
  if (!topic) return messages;

  return messages.filter((message) => {
    if (!message.topics || message.topics.length === 0) {
      return topic === 'default';
    }
    return message.topics.includes(topic);
  });
}

export async function updateInboxMessageOpenState(queueId: string, opened: boolean): Promise<void> {
  const store = await getInboxStore();
  if (!store.name) return;

  const response = await updateMessage(queueId, { opened });

  if (!response || response.status < 200 || response.status >= 300) {
    const errorMsg = `Failed to mark inbox message opened: ${response?.status ?? 'unknown error'}`;
    log(errorMsg);
    throw new Error(errorMsg);
  }

  // The user changed while the request was out: the message isn't in this
  // user's inbox, and the previous user's cache is theirs to refresh.
  if (!store.isCurrent()) {
    log(
      `User changed while inbox message ${queueId} was being updated, leaving the inbox cache alone.`
    );
    return;
  }

  let updatedMessage: InboxMessage | null = null;
  const updatedMessages = commitInboxMessages(store.name, (messages) =>
    messages.map((message) => {
      if (message.queueId !== queueId) return message;
      updatedMessage = { ...message, opened };
      return updatedMessage;
    })
  );

  if (updatedMessage) {
    const action = opened ? 'opened' : 'unopened';
    Gist.events.dispatch(inboxMessageEventName, {
      message: updatedMessage,
      action,
    });
  }

  // An inboxMessageAction listener may have changed the user.
  if (store.isCurrent()) {
    Gist.events.dispatch(messageInboxUpdatedEventName, updatedMessages);
  }
}

export async function removeInboxMessage(queueId: string): Promise<void> {
  const store = await getInboxStore();
  if (!store.name || !store.isCurrent()) return;

  let removedMessage: InboxMessage | null = null;
  const filteredMessages = commitInboxMessages(store.name, (messages) =>
    messages.filter((message) => {
      if (message.queueId !== queueId) return true;
      removedMessage = message;
      return false;
    })
  );

  if (removedMessage) {
    Gist.events.dispatch(inboxMessageEventName, {
      message: removedMessage,
      action: 'dismissed',
    });
  }

  // An inboxMessageAction listener may have changed the user.
  if (store.isCurrent()) {
    Gist.events.dispatch(messageInboxUpdatedEventName, filteredMessages);
  }

  const response = await logUserMessageView(queueId);
  if (!response || response.status < 200 || response.status >= 300) {
    log(`Failed to log inbox message view: ${response?.status ?? 'unknown error'}`);
  }
}

function readInboxMessages(inboxLocalStoreName: string): InboxMessage[] {
  const storedMessages = (getKeyFromLocalStore(inboxLocalStoreName) as InboxMessage[] | null) ?? [];
  const now = new Date();

  return storedMessages.filter((message) => {
    if (!message.expiry) return true;
    const expiryDate = new Date(message.expiry);
    return expiryDate > now;
  });
}

// Reads, changes and writes one user's cached inbox with nothing awaited in
// between, so updates that finish together can't overwrite each other's change.
function commitInboxMessages(
  inboxLocalStoreName: string,
  change: (messages: InboxMessage[]) => InboxMessage[]
): InboxMessage[] {
  const messages = change(readInboxMessages(inboxLocalStoreName));

  const expiryDate = new Date();
  expiryDate.setMinutes(expiryDate.getMinutes() + inboxMessagesLocalStoreCacheInMinutes);
  setKeyToLocalStore(inboxLocalStoreName, messages, expiryDate);

  return messages;
}

// The signed-in user's cache key (null when nobody is). isCurrent() says, with nothing awaited,
// whether that user is still signed in: the key is a hash, which is awaited.
async function getInboxStore(): Promise<{ name: string | null; isCurrent: () => boolean }> {
  const userToken = getUserToken();
  const name = await getInboxMessagesLocalStoreName();
  return { name, isCurrent: () => getUserToken() === userToken };
}

async function getInboxMessagesLocalStoreName(): Promise<string | null> {
  const userToken = await getHashedUserToken();
  if (!userToken) return null;
  return `${inboxMessagesLocalStoreName}.${userToken}`;
}
