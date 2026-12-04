import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { GistConfig, GistEnv } from '../types';

const gist = vi.hoisted(() => ({ config: undefined as GistConfig | undefined }));
vi.mock('../gist', () => ({ default: gist }));
vi.mock('../utilities/log', () => ({ log: vi.fn() }));

import {
  settings,
  queueApiEndpoint,
  realtimeApiEndpoint,
  engineApiEndpoint,
  rendererBaseUrl,
  rendererOrigin,
} from './settings';

const PROXY = 'https://cio.example.com';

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

  it.each<GistEnv>(['prod', 'dev', 'local'])(
    'reads the same %s hosts as the settings table when no endpoints are given',
    (env) => {
      gist.config = { siteId: 'site-id', env };
      expect(queueApiEndpoint()).toBe(settings.GIST_QUEUE_API_ENDPOINT[env]);
      expect(realtimeApiEndpoint()).toBe(settings.GIST_QUEUE_REALTIME_API_ENDPOINT[env]);
      expect(engineApiEndpoint()).toBe(settings.ENGINE_API_ENDPOINT[env]);
      expect(rendererBaseUrl()).toBe(settings.GIST_VIEW_ENDPOINT[env]);
      expect(rendererOrigin()).toBe(settings.RENDERER_HOST[env]);
    }
  );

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
        queue: `${PROXY}/consumer`,
        renderer: `${PROXY}/renderer/3.0`,
      },
    };
    expect(queueApiEndpoint()).toBe(`${PROXY}/consumer`);
    expect(rendererBaseUrl()).toBe(`${PROXY}/renderer/3.0`);
    expect(rendererOrigin()).toBe(PROXY);
    expect(realtimeApiEndpoint()).toBe('https://realtime.cloud.gist.build');
    expect(engineApiEndpoint()).toBe('https://engine.api.gist.build');
  });

  it('drops trailing slashes, since every caller appends a path that starts with one', () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: {
        queue: `${PROXY}/consumer/`,
        realtime: `${PROXY}/realtime//`,
        engine: `${PROXY}/engine/`,
        renderer: `${PROXY}/renderer/3.0/`,
      },
    };
    expect(queueApiEndpoint()).toBe(`${PROXY}/consumer`);
    expect(realtimeApiEndpoint()).toBe(`${PROXY}/realtime`);
    expect(engineApiEndpoint()).toBe(`${PROXY}/engine`);
    expect(rendererBaseUrl()).toBe(`${PROXY}/renderer/3.0`);
  });

  it("trusts renderer events from the custom renderer's origin", () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: { renderer: 'https://cio.example.com:8443/renderer/3.0' },
    };
    expect(rendererOrigin()).toBe('https://cio.example.com:8443');
  });

  it('resolves a relative renderer endpoint against the page, so a same-origin proxy path works', () => {
    gist.config = { siteId: 'site-id', endpoints: { renderer: '/gist/renderer/3.0' } };
    expect(rendererOrigin()).toBe(window.location.origin);
  });

  it("keeps the env's renderer origin for a renderer endpoint it can't parse", () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: { renderer: 'https://cio example.com/renderer' },
    };
    expect(rendererOrigin()).toBe('https://code.gist.build');
  });

  it("never trusts the opaque origin of a renderer endpoint that isn't http(s)", () => {
    gist.config = { siteId: 'site-id', endpoints: { renderer: 'file:///opt/app/renderer/3.0' } };
    expect(rendererOrigin()).toBe('https://code.gist.build');
  });
});

describe('endpoint warnings', () => {
  let warn: MockInstance<typeof console.warn>;
  let fresh: typeof import('./settings');

  beforeEach(async () => {
    // A fresh module each time, because the frame warning prints once per page load.
    vi.resetModules();
    fresh = await import('./settings');
    gist.config = { siteId: 'site-id', env: 'prod' };
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  describe("a renderer on the page's own origin", () => {
    it("warns when the renderer endpoint has the page's origin", () => {
      gist.config = {
        siteId: 'site-id',
        endpoints: { renderer: `${window.location.origin}/cio/renderer/3.0` },
      };

      fresh.warnIfRendererOnPageOrigin();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`this page's own origin (${window.location.origin})`)
      );
    });

    it("warns for a relative renderer endpoint, which is on the page's origin too", () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: '/cio/renderer/3.0' } };

      fresh.warnIfRendererOnPageOrigin();

      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('stays quiet for a renderer on a host of its own', () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: `${PROXY}/renderer/3.0` } };

      fresh.warnIfRendererOnPageOrigin();

      expect(warn).not.toHaveBeenCalled();
    });

    it('stays quiet when the setup gives no renderer endpoint', () => {
      fresh.warnIfRendererOnPageOrigin();
      gist.config = { siteId: 'site-id', endpoints: { queue: `${PROXY}/consumer` } };
      fresh.warnIfRendererOnPageOrigin();

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('a message frame on another origin', () => {
    it("warns once per page load, naming both origins, when a custom renderer's frame reports from elsewhere", () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: `${PROXY}/renderer/3.0` } };

      fresh.warnOfFrameOnAnotherOrigin('https://code.gist.build');
      fresh.warnOfFrameOnAnotherOrigin('https://code.gist.build');
      fresh.warnOfFrameOnAnotherOrigin('https://elsewhere.example.com');

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(
          /ignored a message frame on https:\/\/code\.gist\.build because endpoints\.renderer is on https:\/\/cio\.example\.com\b/
        )
      );
    });

    it('stays quiet when the setup gives no renderer endpoint', () => {
      fresh.warnOfFrameOnAnotherOrigin('https://elsewhere.example.com');
      gist.config = { siteId: 'site-id', endpoints: { queue: `${PROXY}/consumer` } };
      fresh.warnOfFrameOnAnotherOrigin('https://elsewhere.example.com');

      expect(warn).not.toHaveBeenCalled();
    });
  });
});
