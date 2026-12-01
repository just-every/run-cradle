# Install Cradle

Cradle runs on macOS, Linux or Windows with WSL2. Follow the
[checkout bootstrap](../README.md#run-it-on-your-computer) to clone the source
with Git, install pinned rer 0.2.152 and use Node 22.20.0 and pnpm 10.12.4.
In these examples, use `pnpm exec rer` when the pinned CLI is only installed
in the checkout.

## Run it on your computer

```sh
rer setup --owner-email owner@run-cradle.test --non-interactive
rer dev
```

Setup prepares a local owner and applies migrations. To choose workspace
details at the same time, use the private answers file in the
[README](../README.md#run-it-on-your-computer). Open the `RER_OPEN` address that
dev prints. Handle the address as a credential. No email is sent locally.
Finish any remaining details at `/setup` and edit them later in Settings.
Stop with `rer dev --stop` and resume with `rer dev`.

## Move or reset your data

Stop dev/preview first. Export before you reset anything you want to keep:

```sh
rer export --output exports/workspace.rer
rer reset --yes
rer import --input exports/workspace.rer --yes
rer setup --owner-email owner@run-cradle.test --non-interactive
rer dev
```

Setup recreates local configuration and the local owner. Use your preferred
local email in the setup command. Before setup, `rer doctor` may report the
local inputs that setup creates.

Import needs an empty installation and your confirmation. [Installation archives](installation-archives.md) explains what moves and what you approve again.

## Host it online

**Or let Run Edit Run host it.** [Run Edit Run](https://app.runeditrun.com/?product=cradle&plan=assisted) can set Cradle up on your own Cloudflare account and keep it updated; sign-ups are by request for now.

To do it yourself, follow the [hosting instructions](installation.md#host-it-online) to create a
private configuration file (mode 0600) with your Cloudflare credentials, receiving
owner email and email provider settings. Deploy does not ask setup questions.
Always set `OWNER_EMAIL` explicitly: the local trial address `owner@run-cradle.test`
cannot receive mail.

```sh
rer deploy --environment production --env-file "$HOME/cradle-production.env" --dry-run
rer deploy --environment production --env-file "$HOME/cradle-production.env"
```

Dry-run builds and validates locally without provider calls. A healthy deployment
claims the owner automatically. After deployment completes, open `/signin` on
its hosted URL and confirm the emailed link. A failed owner claim must be resolved
by completing deployment before sign-in can work.
Repeat deployment keeps the existing owner and secrets. A public-main push
redeploys the marketing site, not your installation.

To update, preserve customisations, merge source updates, run `rer install` and
`rer verify`, then deploy with the same environment and private file. Keep the
`.rer/deploy` records. To delete the hosted installation **and its data**, save
any exports you need first, then run:

```sh
rer deploy --environment production --env-file "$HOME/cradle-production.env" --remove --yes
```

`rer deploy --remove --yes` defaults to production. Rer removes only the resources
listed in that environment's deployment record and checks that they are gone.
