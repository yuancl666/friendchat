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
npm install
node scripts/build.mjs   # builds dist/ single-file site + deploy zip
```
Source of truth is `no-signup/` (`app.mjs`, `i18n.mjs`, `index.html`,
`styles.css`). Deploy the built static site to any static host
(e.g. Cloudflare Pages); see `docs/DEPLOYMENT.md`.

## Architecture & privacy
No backend: presence/matching via ephemeral Nostr events, friend messages
NIP-44 encrypted with expiration tags. Relay deletion/expiry is best-effort;
clients enforce the 30-message / 12-hour / clear rules locally.
See `docs/ARCHITECTURE.md`.

## License
MIT
