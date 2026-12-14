# Product metrics

Wallaby can tell whoever runs an instance whether people use what it offers: how much they listen, whether saved articles get read, and which Studio features lead readers to upgrade. It does this on the instance itself. There is no third-party analytics service, no tracking script, and nothing is sent anywhere; the only person who sees the results is an administrator, on the **Usage** card under **Administration**.

## What is recorded

Each event is one row in the `UsageEvent` table:

| Field | Contents |
|---|---|
| `userId` | The reader, so their events can be deleted when they opt out or their account is removed |
| `kind` | What happened (see below) |
| `entryId` | The saved article's opaque ID, when the event is about one; never its title, address, or text |
| `feature` | A plan feature key such as `summary` or `audio_overview`, for Studio events only |
| `value` | A number: seconds listened for `listen_seconds`, 0 for a Studio feature the plan did not include, otherwise 1 |
| `createdAt` | When |

The kinds:

| Kind | Recorded by | When |
|---|---|---|
| `saved` | Server | An article is newly saved from the app, the API, or the browser companion (not imports); once per article |
| `opened` | Server for the web reader, apps through `POST /api/usage` | An article is opened; reopening it within 30 minutes counts once |
| `listen_seconds` | Web listen bar and apps | Seconds actually spent listening to an article, sent about once a minute and when listening stops |
| `listen_completed` | Web listen bar and apps | Listening reached the end of the article's last paragraph |
| `studio_feature_used` | Server | A Studio feature finished (and was charged), or was refused because the reader's plan does not include it |
| `briefing_ready`, `briefing_opened` | Daily briefing | A reader's daily briefing was ready, and they opened it |
| `upgraded` | Server | A reader moved from the free plan to a paid one, labelled with the last Studio feature they used or tried |

## What is not recorded

- Article titles, addresses, domains, content, highlights, notes, tags, search terms, questions asked of Studio, or anything else a reader wrote or read.
- Devices, browsers, IP addresses, locations, or time zones.
- Anything about readers who turned metrics off.

## Opting out

Metrics are on by default. Each reader can turn them off under **Settings → Usage metrics**, or with `PATCH /api/preferences` `{ "usageMetrics": false }` from an app. From then on no events are recorded for them, and the events already recorded are deleted at once. Totals already added to past days stay, since they no longer belong to anyone.

## Retention and aggregation

Raw events are kept for 90 days. The maintenance job (`npm run maintenance:prune`, run hourly by the worker) first adds them to `UsageDay`, one row per UTC day and kind with the number of events, distinct readers, distinct reader–article pairs, and the sum of values, and then deletes events older than 90 days. `UsageDay` holds no user or article IDs and is kept. Opening the administration page refreshes the totals so the current week is included.

## The Usage card

For each of the last 12 weeks (Monday to Sunday, UTC):

- **Listening (min)**: total minutes listened.
- **Listened to the end**: articles heard to the last paragraph, as a share of articles listened to. Counted per day, so an article listened to over two days counts twice in the denominator.
- **Saves**, and **Opened or heard within 7 days**: of the articles saved that week, the share opened or listened to within seven days of saving. The latest week fills in over the following week.
- **Briefings opened**: readers who opened their daily briefing, as a share of readers who received one, summed over days. Empty until the daily briefing records `briefing_ready` and `briefing_opened`.
- **Upgrades**: readers who moved from the free plan to a paid one; below the table, the last Studio feature each tried before upgrading, totalled over the 12 weeks.
