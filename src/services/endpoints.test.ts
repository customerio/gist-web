import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import type { GistConfig, GistEnv } from '../types';

const gist = vi.hoisted(() => ({ config: undefined as GistConfig | undefined }));
vi.mock('../gist', () => ({ default: gist }));
vi.mock('../utilities/log', () => ({ log: vi.fn() }));

import {
  settings,
  queueApiEndpoint,
  realtimeApiEndpoint,
  rendererBaseUrl,
  rendererOrigin,
} from './settings';

const PROXY = 'https://cio.example.com';

// Gives the page a <base> element, as some apps set, for the length of one test.
function withBase(href: string, run: () => void): void {
  const base = document.createElement('base');
  base.href = href;
  document.head.appendChild(base);
  try {
    run();
  } finally {
    base.remove();
  }
}

// Puts the page at another address, such as a desktop app's file:// page, for
// the length of one test.
function onPage(href: string, run: () => void): void {
  const page = window.location;
  Object.defineProperty(window, 'location', {
    value: { href, origin: new URL(href).origin },
    configurable: true,
    writable: true,
  });
  try {
    run();
  } finally {
    Object.defineProperty(window, 'location', { value: page, configurable: true, writable: true });
  }
}

describe('endpoints', () => {
  beforeEach(() => {
    gist.config = { siteId: 'site-id', env: 'prod' };
  });

  it("uses the env's Gist hosts when the setup gives no endpoints", () => {
    expect(queueApiEndpoint()).toBe('https://consumer.cloud.gist.build');
    expect(realtimeApiEndpoint()).toBe('https://realtime.cloud.gist.build');
    expect(rendererBaseUrl()).toBe('https://renderer.gist.build/3.0');
    expect(rendererOrigin()).toBe('https://code.gist.build');
  });

  it.each<GistEnv>(['prod', 'dev', 'local'])(
    'reads the same %s hosts as the settings table when no endpoints are given',
    (env) => {
      gist.config = { siteId: 'site-id', env };
      expect(queueApiEndpoint()).toBe(settings.GIST_QUEUE_API_ENDPOINT[env]);
      expect(realtimeApiEndpoint()).toBe(settings.GIST_QUEUE_REALTIME_API_ENDPOINT[env]);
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
        renderer: `${PROXY}/renderer`,
      },
    };
    expect(queueApiEndpoint()).toBe(`${PROXY}/consumer`);
    expect(rendererBaseUrl()).toBe(`${PROXY}/renderer/3.0`);
    expect(rendererOrigin()).toBe(PROXY);
    expect(realtimeApiEndpoint()).toBe('https://realtime.cloud.gist.build');
  });

  it.each<[GistEnv, string]>([
    ['prod', '/3.0'],
    ['dev', '/3.0'],
    ['local', ''],
  ])(
    "adds the %s renderer version to the setup's renderer route, as the env's own renderer URL has it",
    (env, version) => {
      gist.config = { siteId: 'site-id', env, endpoints: { renderer: `${PROXY}/renderer` } };
      expect(rendererBaseUrl()).toBe(`${PROXY}/renderer${version}`);
      expect(settings.GIST_VIEW_ENDPOINT[env].endsWith(version)).toBe(true);
    }
  );

  it('drops trailing slashes, since every caller appends a path that starts with one', () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: {
        queue: `${PROXY}/consumer/`,
        realtime: `${PROXY}/realtime//`,
        renderer: `${PROXY}/renderer/`,
      },
    };
    expect(queueApiEndpoint()).toBe(`${PROXY}/consumer`);
    expect(realtimeApiEndpoint()).toBe(`${PROXY}/realtime`);
    expect(rendererBaseUrl()).toBe(`${PROXY}/renderer/3.0`);
  });

  it("trusts renderer events from the custom renderer's origin", () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: { renderer: 'https://cio.example.com:8443/renderer' },
    };
    expect(rendererOrigin()).toBe('https://cio.example.com:8443');
  });

  it('resolves a relative renderer endpoint against the page, so a same-origin proxy path works', () => {
    gist.config = { siteId: 'site-id', endpoints: { renderer: '/gist/renderer' } };
    expect(rendererBaseUrl()).toBe(`${window.location.origin}/gist/renderer/3.0`);
    expect(rendererOrigin()).toBe(window.location.origin);
  });

  it("keeps a relative renderer's frame and trusted origin on the page when a <base> names another host", () => {
    withBase('https://static.example.com/app/', () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: '/cio/renderer' } };
      expect(rendererBaseUrl()).toBe(`${window.location.origin}/cio/renderer/3.0`);
      expect(rendererOrigin()).toBe(window.location.origin);
    });
  });

  it("keeps the env's renderer origin for a relative renderer on a file:// page, whose origin is opaque", () => {
    onPage('file:///app/index.html', () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: '/cio/renderer' } };
      expect(rendererOrigin()).toBe('https://code.gist.build');
    });
  });

  it("keeps the env's renderer origin for a renderer endpoint it can't parse", () => {
    gist.config = {
      siteId: 'site-id',
      endpoints: { renderer: 'https://cio example.com/renderer' },
    };
    expect(rendererBaseUrl()).toBe('https://cio example.com/renderer/3.0');
    expect(rendererOrigin()).toBe('https://code.gist.build');
  });

  it("never trusts the opaque origin of a renderer endpoint that isn't http(s)", () => {
    gist.config = { siteId: 'site-id', endpoints: { renderer: 'file:///opt/app/renderer' } };
    expect(rendererBaseUrl()).toBe('file:///opt/app/renderer/3.0');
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
        endpoints: { renderer: `${window.location.origin}/cio/renderer` },
      };

      fresh.warnOfRendererEndpointProblems();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`this page's own origin (${window.location.origin})`)
      );
    });

    it("warns for a relative renderer endpoint, which is on the page's origin too", () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: '/cio/renderer' } };

      fresh.warnOfRendererEndpointProblems();

      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('stays quiet for a renderer on a host of its own', () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: `${PROXY}/renderer` } };

      fresh.warnOfRendererEndpointProblems();

      expect(warn).not.toHaveBeenCalled();
    });

    it('warns for a relative renderer when a <base> names another host, since the frame stays on the page', () => {
      withBase('https://static.example.com/app/', () => {
        gist.config = { siteId: 'site-id', endpoints: { renderer: '/cio/renderer' } };

        fresh.warnOfRendererEndpointProblems();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(`this page's own origin (${window.location.origin})`)
        );
      });
    });

    it('stays quiet when the setup gives no renderer endpoint', () => {
      fresh.warnOfRendererEndpointProblems();
      gist.config = { siteId: 'site-id', endpoints: { queue: `${PROXY}/consumer` } };
      fresh.warnOfRendererEndpointProblems();

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('a renderer endpoint with no http(s) origin', () => {
    it.each([
      ['a file: URL', 'file:///opt/app/renderer'],
      ['a URL it cannot parse', 'https://cio example.com/renderer'],
    ])('warns at setup for %s, since no message can show', (_, renderer) => {
      gist.config = { siteId: 'site-id', endpoints: { renderer } };

      fresh.warnOfRendererEndpointProblems();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(
          `endpoints.renderer "${renderer}" doesn't resolve to an http(s) URL on this page`
        )
      );
    });

    it('warns for a relative renderer on a file:// page, as in a desktop app', () => {
      onPage('file:///app/index.html', () => {
        gist.config = { siteId: 'site-id', endpoints: { renderer: '/cio/renderer' } };

        fresh.warnOfRendererEndpointProblems();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("doesn't resolve to an http(s) URL")
        );
      });
    });

    it('leaves its frames to the setup warning, which names the endpoint', () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: 'file:///opt/app/renderer' } };

      fresh.warnOfFrameOnAnotherOrigin('file://');

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('a renderer endpoint that carries the renderer version', () => {
    it.each([`${PROXY}/renderer/3.0`, `${PROXY}/renderer/3.0/`])(
      'warns at setup for %s, since the SDK adds the version again',
      (renderer) => {
        gist.config = { siteId: 'site-id', endpoints: { renderer } };

        fresh.warnOfRendererEndpointProblems();

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            'endpoints.renderer ends with /3.0, the renderer version this SDK adds itself'
          )
        );
      }
    );

    it('stays quiet in an env whose own renderer URL has no version, as locally', () => {
      gist.config = {
        siteId: 'site-id',
        env: 'local',
        endpoints: { renderer: `${PROXY}/renderer` },
      };

      fresh.warnOfRendererEndpointProblems();

      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('a message frame on another origin', () => {
    it("warns once per page load, naming both origins, when a custom renderer's frame reports from elsewhere", () => {
      gist.config = { siteId: 'site-id', endpoints: { renderer: `${PROXY}/renderer` } };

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
