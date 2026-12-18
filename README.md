# Satchel

Recipes, meal plans and shopping lists for the household, at https://satchel.adrianlam.com.

**Was Chow until 18 Dec 2026.** Only the name, icon and address changed. The repo, the Worker
(`chow`), its database, R2 bucket, service bindings (`ChowHome`, `ChowSave`, `ChowShop`), the
`x-chow` header and the iPhone app's bundle id (`com.adrianlam.chow`) keep the old name so
nothing that talks to it breaks. chow.adrianlam.com still answers: page visits get a 301 to
satchel.adrianlam.com (`src/origin.js`), API calls (iPhone app, Home Assistant) work as before.

It is also the household's planner for the less-everyday things:

- **Trips** (`#/trips`): a packing list made from a template and the trip's nights, people,
  activities and weather (Open-Meteo forecast, or last year's weather for later trips), ticked
  once to go and again to come home, with "still to buy" items sent to a shopping list; a
  day-by-day plan of flights, trains, stays, activities and notes with booking references and
  attached files; routes and times between stops (Google Routes, transit included) with live
  PTV departures for Victorian stations; weather, exchange rate and public holidays for the
  destination; read-only share links (`/share/trip/#token`) with a calendar feed.
- **Cards** (`#/cards`, **iPhone app only**): loyalty, membership and library cards with a big
  barcode for the checkout (Code 128, EAN-13 and QR drawn on the page, so it works offline),
  logos found from the shop's website, and **Add to Apple Wallet**. The cards are kept only in
  the iPhone's Keychain, synced by iCloud Keychain (`ios/Chow/CardStore.swift`): never in D1,
  never on the website. To make a Wallet pass the app sends the one card to
  `POST /api/v1/cards/pass`; the Worker signs it (src/wallet.js, WebCrypto, no packages) and
  keeps nothing (the PIN never goes in the pass). Set up once in Settings > Apple
  Wallet: Satchel makes the signing request, Apple returns the certificate.

## Outside services (all optional)

| Secret | Used for | Without it |
| --- | --- | --- |
| `GOOGLE_MAPS_KEY` | Place search, routes with times, the trip map (Places API (New), Routes API, Maps Static API), called only by the Worker | Destinations are found with Open-Meteo; no routes or map |
| `PTV_DEVID`, `PTV_KEY` | Live departures for Victorian train, tram and bus stops in a route | No live departures |

Weather (Open-Meteo), holidays (Nager.Date) and exchange rates (Frankfurter) need no key.
Kennel can pause maps calls with the `chow:maps` flag.
