# Friendchat

Anonymous random-matching chat. No sign-up, no accounts, no server of your own:
stranger chat runs over public Nostr relays, messages live only until page
refresh/leave. Live demo: https://friendchat-app.pages.dev

## Features
- Random 1:1 matching with region filter and live online counts
- 8 languages, country passport (195 sovereign-country stamps)
- Optional friends (max 10): end-to-end encrypted staging on public relays,
  30 messages per conversation, 12-hour burn, clear/delete with tombstone
  rejection so deleted messages never reappear on either client

## Develop
```bash
npm ci
npm run build   # builds dist/ (chat.html + _headers + _redirects)
```
Source of truth is `no-signup/` (`app.mjs`, `i18n.mjs`, `index.html`,
`styles.css`). Deploy the `dist/` directory to a static host that honors
`_redirects`/`_headers` (e.g. Cloudflare Pages or Netlify): `/` redirects to
`/chat.html`. On a plain static host without redirect support, rename
`dist/chat.html` to `index.html` and serve that instead. If a `zip` command
is available the build also produces `cloudflare/friendchat-site-v3.zip` for
dashboard upload; without it the build still succeeds. See
`docs/DEPLOYMENT.md`.

## Architecture & privacy
No backend: presence/matching via ephemeral Nostr events, friend messages
NIP-44 encrypted with expiration tags. Relay deletion/expiry is best-effort;
clients enforce the 30-message / 12-hour / clear rules locally.
See `docs/ARCHITECTURE.md`.

## License
MIT
