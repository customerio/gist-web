# Gist for Web

[![npm version](https://img.shields.io/npm/v/customerio-gist-web.svg?style=flat-square)](https://www.npmjs.com/package/customerio-gist-web)
[![GitHub Actions](https://img.shields.io/github/actions/workflow/status/customerio/gist-web/release_version.yml?branch=develop&style=flat-square)](https://github.com/customerio/gist-web/actions)
[![npm downloads](https://img.shields.io/npm/dm/customerio-gist-web.svg?style=flat-square)](https://www.npmjs.com/package/customerio-gist-web)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)

> Build beautiful in-app flows with no code and deliver them instantly to your app/website. [Customer.io](https://customer.io)

## 🚀 Quick Start

### Installation

```bash
npm install customerio-gist-web
```

## 📌 Embedded messages

An embedded message is one the host page supplies directly, rather than one
delivered through a campaign or broadcast. The message travels in the page's own
markup, so it renders on a landing page that has no other Customer.io setup.

Declare a container and a payload block:

```html
<div data-cio-embed="emb_7Fq2xk"></div>
<script type="application/json" data-cio-embed-payload="emb_7Fq2xk">
  {
    "v": 1,
    "embedId": "emb_7Fq2xk",
    "display": { "frequency": "untilDismissed" },
    "message": {
      "messageId": "gist-html-9f2c8b",
      "properties": { "gist": { "encodedMessageHtml": "H4sIAAAA…" } }
    }
  }
</script>
```

`Gist.mountEmbeds()` renders every block on the page; `Gist.embed(payload)`
renders one programmatically. Both initialize the SDK in embed-only mode when
nothing else has set it up, and both are safe to call more than once — an embed
already rendered on the page is skipped, so a host can call them again after
injecting markup.

`frequency` decides how often the message comes back:

| Value              | Behaviour                                                                        |
| ------------------ | -------------------------------------------------------------------------------- |
| `always` (default) | Renders on every page load; closing hides it for that load only. Stores nothing. |
| `untilDismissed`   | Once closed, stays hidden. A snooze is not a close — see below.                  |
| `onceEver`         | Renders once per browser.                                                        |

A payload also carries the reporting identity for the message — `contentId` and
`templateId`, both integers, in `properties.gist`, exactly as a broadcast
carries its own. The content pipeline requires both and drops events without
them, so an embed published without them renders but reports nothing (the
analytics layer logs when that happens).

A snooze is not a dismissal: `gist://snooze?showIn=<minutes>` hides the message
and shows it again once the time is up, whatever the frequency rule says.

Every embed's state lives in one key, `gist.web.embeds`: the ids that may not
render, mapped to `true` for never again or to the moment a snooze makes them
eligible again. Presence is the whole answer, so the lot clears in one call:

```js
localStorage.removeItem('gist.web.embeds'); // or Gist.resetEmbed(embedId) for one
```

The record carries a rolling 365-day expiry, refreshed once on any page load
that reads it — so `onceEver` and a permanent dismissal hold for as long as the
visitor keeps coming back, while a record nobody has visited for a year is
collected. Any storage failure resolves to "render", so a blocked store can
never leave a hole in the customer's layout.

Embed-only mode (`Gist.setup({ embedOnly: true })`) starts none of the delivery
machinery: no user queue, SSE, guest session, inbox or preview session, and user
tokens are ignored. Leave it unset on a page that also receives in-app messages —
embeds and queue-delivered messages work side by side.

`Gist.mountEmbeds()` initializes embed-only mode only when the page actually
declares an embed, so a snippet can call it on pages that have none without
consequence. On a page that has both embeds and in-app messaging, still call
`setup()` first — otherwise the auto-init wins and delivery never starts (the SDK
warns when that happens).

## 🔀 Reverse proxy

A site whose visitors can't reach Gist's hosts, such as an app inside locked-down
networks, can send its in-app requests through a reverse proxy on its own
domain. Give `setup()` the proxy's URLs:

```js
Gist.setup({
  siteId: 'YOUR_SITE_ID',
  endpoints: {
    queue: 'https://cio.example.com/consumer',
    realtime: 'https://cio.example.com/realtime',
    renderer: 'https://cio.example.com/renderer',
  },
});
```

| Endpoint   | What it serves                                   | The proxy forwards to               |
| ---------- | ------------------------------------------------ | ----------------------------------- |
| `queue`    | the message queue, view logs, inbox and branding | `https://consumer.cloud.gist.build` |
| `realtime` | the realtime stream (server-sent events)         | `https://realtime.cloud.gist.build` |
| `renderer` | the frame each message renders in                | `https://renderer.gist.build`       |

Give each endpoint the proxy's route alone. The SDK adds the paths it calls,
the renderer's version included, so an SDK upgrade needs no change on the proxy
or in the setup. Each endpoint left out keeps Gist's own host. Messages built in
the legacy in-app editor fetch their content from
`engine-consumer-api.cloud.gist.build`, outside the proxy.

The SDK only acts on events from the renderer's origin, so the message frame has
to stay on the proxy. `renderer.gist.build` answers with a redirect to
`code.gist.build`: the proxy rewrites that redirect onto itself and serves
`code.gist.build`'s files too. A proxy that passes the redirect to the browser
shows no messages, and the SDK warns in the console.

Give the proxy a subdomain of its own. Message frames have no sandbox, so a
renderer on the page's own origin lets message content reach the page's cookies,
storage and DOM. That still works, with a console warning.

On a page with embeds, call `setup()` before mounting them: the embed-only
auto-init has no endpoints.

## 🧪 Development

### Local Testing

1. Clone the repository
2. Install dependencies: `npm install`
3. Start the dev server: `npm start`
4. Navigate to: [`http://127.0.0.1:8081/examples/`](http://127.0.0.1:8081/examples/)

### Build Locally

```bash
npm run build:prod
```

### Scripts

- `npm test` - Run tests
- `npm run typecheck` - Type check the project
- `npm run lint` - Lint the codebase
- `npm run format` - Format code with Prettier

## 📦 Releases

### Feature Release Process

1. Merge PR into `develop` branch
2. Navigate to the [Feature Release Action](https://github.com/customerio/gist-web/actions/workflows/release_version.yml)
3. Click **Run Workflow**
4. Select version type:
   - **patch** - Bug fixes and minor updates
   - **minor** - New features and enhancements
   - **major** - Breaking changes or major API updates

### Hotfix Release Process

1. Merge PR into `master` branch
2. Navigate to the [Hotfix Release Action](https://github.com/customerio/gist-web/actions/workflows/release_hotfix.yml)
3. Click **Run Workflow**

---

<div align="center">
  <strong>Made with ❤️ by <a href="https://customer.io">Customer.io</a></strong>
</div>
