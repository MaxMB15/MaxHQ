# Counter

Counts how many devices run MaxHQ each day, without knowing whose. The apps send it one message on a day they're used, and only after the person said yes. The counter adds one to that day's totals and keeps nothing else: no message, no IP address and no logs. The [Privacy page](https://maxmb15.github.io/MaxHQ/privacy/) tells people the same, so change both together.

**The rule for anything added here:** the counter learns that someone uses MaxHQ, never how. It takes no agents, models, projects, features or settings, not even as a number.

## The message

A `POST` to `/count`, answered with `204`. Anything that isn't exactly this gets a `400`:

```json
{ "system": "mac", "version": "1.2.0", "week": true, "month": false, "stayed": false }
```

| Field     | What it says                                                                 |
| --------- | ---------------------------------------------------------------------------- |
| `system`  | `mac`, `windows`, `linux`, `ios` or `android`                                |
| `version` | MaxHQ's version, as three numbers                                            |
| `week`    | The first time this week, which starts on Monday                             |
| `month`   | The first time this month                                                    |
| `stayed`  | The first time since 30 days after the very first message. True once at most |

Days, weeks and months are in UTC. The device works out `week` and `month` itself from the day it last sent a message, so no ID is needed to tell a returning device from a new one. For `stayed` it also keeps the day of its first message, until that flag is sent or the person says no.

## What the numbers mean

- A day's `devices` are the devices used that day, the sum of `week` over a week is that week's devices, and the sum of `month` is that month's.
- `stayed` is how many devices reached 30 days that day. A device sends it with its first message from day 30 on, however long it was away. Someone who said no in between never sends it. It's a number to watch grow, not a share: the counter isn't told which messages are a device's first.
- They count devices, not people. Someone with a Mac and a phone who said yes on both counts twice. Servers and containers never count, since `maxd` sends nothing.
- They only hold the people who said yes, so the real number is higher.
- Installing the app again starts over, and can count a device twice in a week or month.
- Anyone can send a message, so take the totals as a good guess and not as proof.

## Setting it up

It runs on Cloudflare Workers with a D1 database, in a Cloudflare account of yours. The free plan is far more than it needs. From the root of the repository:

1. Sign in with `pnpm dlx wrangler@4 login`.
2. Make the database, whose totals then stay in the EU:

    ```sh
    cd counter
    pnpm dlx wrangler@4 d1 create maxhq-counter --jurisdiction eu
    ```

3. Put the `database_id` it prints in `wrangler.toml`, and commit that. It isn't a secret.
4. Make the table, then deploy:

    ```sh
    pnpm dlx wrangler@4 d1 execute maxhq-counter --remote --file schema.sql
    pnpm run deploy
    ```

5. Check it with the address the deploy printed. It should answer `400`, which counts nothing:

    ```sh
    curl -i -X POST https://<the address>/count -d hello
    ```

6. Set the repository variable `MAXHQ_COUNTER_URL` to `https://<the address>/count`, on GitHub under Settings, Secrets and variables, Actions, Variables. The next release's apps ask their question and count. A build without the variable never asks and never sends anything.

Keep `[observability]` off, and turn on neither Logpush nor `wrangler tail`. Cloudflare turns logs on for a new worker, and they can hold the IP address of everyone who sends a message.

## Reading the totals

```sh
pnpm --filter ./counter run stats
```

It shows the devices by day, week and month, and which systems and versions were used.
