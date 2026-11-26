# Rateway

Compare ways to exchange or send money between countries: bank transfers, transfer services, cards and cash.
The site ranks options by the amount you actually receive and explains each step. It never moves money.

## Run locally

```
node server.js        # http://localhost:3000
npm test              # offline smoke test
```

No dependencies; Node 20+.

## How data is refreshed

`server.js` refreshes data in the background and serves it at `/api/data`.
Bundled snapshots in `data/` are used until the first refresh succeeds.

| Data | Source | Every |
|---|---|---|
| Market rates (160+ currencies) | open.er-api.com | 3 h |
| Official rates | ECB, Bank of Russia (cbr-xml-daily.ru), National Bank of Georgia | 6 h |
| Real provider quotes, 58 pairs | Wise public comparison API | 20 h |
| Named banks / exchange offices | allratestoday.com (Yerevan); bank.kz (Almaty) and sravni.ru (Moscow) snapshot | 20 h |

Refreshes run when the service is awake: on the free Render plan it sleeps after 15 minutes without traffic
and catches up on the next visit. `/api/status` shows the last refresh of each data set.

## Deploy on Render

`render.yaml` defines one free web service. In Render: **New → Blueprint**, pick this repository, **Apply**.

## Source of the page

`public/index.html` is generated from the sources in the project build (texts in five languages plus logic).
