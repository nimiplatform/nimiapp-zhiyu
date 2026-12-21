# nimiapp-zhiyu

Zhiyu is an independent companion app for Nimi. Discover a character, return to a conversation, or hand a confirmed brief to your chosen work app.

[User guide](NIMI_APP.md) · [中文使用说明](NIMI_APP.zh.md)

## Development

Use Node 24.24 and pnpm 10.34.9. SDK, Kit and App Shell 0.27.0 and App Tools 0.18.0 are pending publication. To run the candidate now, supply matching archives for these packages and the platform binding through temporary `pnpm-workspace.yaml` overrides, then run `pnpm install`. Keep the overrides and the resulting `pnpm-lock.yaml` local. After publication, remove the overrides and run `pnpm install` from the registry. Commit that lockfile before running frozen installs in CI.

Sign in to Home, enable Developer Mode, and run `pnpm dev` in this repository. For a registered project use `pnpm dev -- --list-registrations` and `pnpm dev -- --resume <selector>`. Run `pnpm run check`, `pnpm test` and `pnpm run build:electron` to check the desktop app.

For a same-computer Web session, run `pnpm dev:web` with Developer Mode enabled in Home. Confirm the project there and open the printed HTTP address.

For a Web session through the official Realm, use `pnpm dev:web -- --realm official`. First fill in the approved HTTPS origin, redirect URI and client ID under `local_development.web` in `nimi.app.yaml` and provide a trusted certificate for that origin. This checkout leaves those official values blank. Sign in through the browser and confirm the source in Home on the primary computer.

Run `pnpm build:web` to build the renderer. Android source is retained outside this beta.

## Source

Extracted from [Nimi](https://github.com/nimiplatform/nimi) at bb857ac8e with the local 0.4 beta changes. See [NOTICE](NOTICE) for the original license.
