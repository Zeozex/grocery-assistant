# Grocery Voice Assistant

A voice-first, dark-themed shopping planner for everyday products in India. Ask naturally, search connected product data, keep a flexible cart, and save shopping preferences.

## What it does

- **Gemini shopping assistant** — understands natural-language requests, asks clarifying questions when important, helps plan quantities and budgets, and can manage the cart and Preferences List.
- **Blinkit live search** — uses QuickCommerceAPI when a valid server key is configured. Live availability and prices are only shown when returned by the connected provider.
- **Product fallback** — Open Food Facts can provide product details; the small demo catalogue is clearly labelled as sample data. No separate Open Prices enrichment service is used.
- **Flexible planning cart** — add products from search results or create a custom item with any ordinary product name, optional brand, pack size, price, store and product link. Unknown prices remain unpriced; the cart persists in this browser.
- **Retailer search shortcuts** — Amazon India and Blinkit search links open the retailer in a separate tab. These are search links, not a live Amazon API or retailer checkout integration.
- **Preferences List** — save Category / Brand / Product combinations plus free-form shopping guidance for pack sizes, preferred stores, substitutions and other shopping habits. Preferences guide the assistant but never add products automatically.
- **Voice input** — browser recording is transcribed through Groq Whisper when configured. The transcript is placed in the input for review before sending.
- **No fake checkout** — the cart is a planning list only. It does not place orders, take payment, or claim retailer fulfillment.
- **No-key startup** — the server can start without credentials; connected services show a setup message and the app still supports manual list planning.

## APIs and data sources

| Service | Purpose | Required server variable |
|---|---|---|
| Gemini | Natural-language assistant and cart/preferences tools | `GEMINI_API_KEY` |
| QuickCommerceAPI | Live Blinkit / supported quick-commerce product data | `QUICKCOMMERCE_API_KEY` |
| Open Food Facts | Product information fallback | No key |
| Groq Whisper | Speech-to-text | `GROQ_API_KEY` |

The app does **not** claim direct Amazon product, price, inventory or checkout API access. Amazon search is an external retailer link. API availability, supported stores and rate limits depend on the provider and your account.

## Environment

Copy `.env.example` to `.env` and add keys on your own machine or hosting dashboard. Never commit secrets.

```env
PORT=3000
GEMINI_API_KEY=
GROQ_API_KEY=
QUICKCOMMERCE_API_KEY=
```

## Run locally

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Run with Docker Compose

```bash
docker compose up --build
```

The app is exposed on port 3000.

## Checks

```bash
npm run build
npm test
```

The tests cover custom cart item validation and unpriced custom item handling.
