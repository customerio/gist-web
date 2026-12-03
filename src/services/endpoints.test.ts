import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GistConfig } from '../types';

const gist = vi.hoisted(() => ({ config: undefined as GistConfig | undefined }));
vi.mock('../gist', () => ({ default: gist }));
vi.mock('../utilities/log', () => ({ log: vi.fn() }));

import {
  queueApiEndpoint,
  realtimeApiEndpoint,
  engineApiEndpoint,
  rendererBaseUrl,
  rendererOrigin,
} from './settings';

describe('endpoints', () => {
  beforeEach(() => {
    gist.config = { siteId: 'site-id', env: 'prod' };
  });

  it("uses the env's Gist hosts when the setup gives no endpoints", () => {
    expect(queueApiEndpoint()).toBe('https://consumer.cloud.gist.build');
    expect(realtimeApiEndpoint()).toBe('https://realtime.cloud.gist.build');
    expect(engineApiEndpoint()).toBe('https://engine.api.gist.build');
    expect(rendererBaseUrl()).toBe('https://renderer.gist.build/3.0');
    expect(rendererOrigin()).toBe('https://code.gist.build');
  });

  it('follows the env when no endpoints are given', () => {
    gist.config = { siteId: 'site-id', env: 'dev' };
    expect(queueApiEndpoint()).toBe('https://consumer.cloud.dev.gist.build');
    expect(realtimeApiEndpoint()).toBe('https://realtime.cloud.dev.gist.build');
  });

  it("uses each endpoint the setup gives, and keeps the env's host for the rest", () => {
    gist.config = {
      siteId: 'site-id',
      env: 'prod',
      endpoints: {
        queue: 'https://inapp.example.com/consumer',
        renderer: 'https://inapp.example.com/renderer/3.0',
      },
    };
    expect(queueApiEndpoint()).toBe('https://inapp.example.com/consumer');
    expect(rendererBaseUrl()).toBe('https://inapp.example.com/renderer/3.0');
    expect(realtimeApiEndpoint()).toBe('https://realtime.cloud.gist.build');
    expect(engineApiEndpoint()).toBe('https://engine.api.gist.build');
  });

  it('drops trailing slashes, since every caller appends a path that starts with one', () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: {
        queue: 'https://inapp.example.com/consumer/',
        realtime: 'https://inapp.example.com/realtime//',
        engine: 'https://inapp.example.com/engine/',
        renderer: 'https://inapp.example.com/renderer/3.0/',
      },
    };
    expect(queueApiEndpoint()).toBe('https://inapp.example.com/consumer');
    expect(realtimeApiEndpoint()).toBe('https://inapp.example.com/realtime');
    expect(engineApiEndpoint()).toBe('https://inapp.example.com/engine');
    expect(rendererBaseUrl()).toBe('https://inapp.example.com/renderer/3.0');
  });

  it("trusts renderer events from the custom renderer's origin", () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: { renderer: 'https://inapp.example.com:8443/renderer/3.0' },
    };
    expect(rendererOrigin()).toBe('https://inapp.example.com:8443');
  });

  it('resolves a relative renderer endpoint against the page, so a same-origin proxy path works', () => {
    gist.config = { siteId: 'site-id', endpoints: { renderer: '/gist/renderer/3.0' } };
    expect(rendererOrigin()).toBe(window.location.origin);
  });
});
