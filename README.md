# Grocery Voice Assistant

A voice-first Indian everyday-shopping assistant with a bundled, offline product catalog, flexible planning cart, and saved shopping preferences.

**Wispr x Scalar Hackathon — Grocery Voice Assistant**

A voice-powered grocery shopping assistant designed to make everyday Indian grocery shopping faster, easier, and more accessible.

Users can speak naturally to add grocery items to their cart, explore products, and interact with the assistant through voice.

🌐 **Try the live website:**  
[https://zeozex.github.io/grocery-assistant/]

🎥 **Project Demo:**  
https://youtu.be/zYFA1V4DfOk

💻 **GitHub Repository:**  
https://github.com/Zeozex/grocery-assistant


## Features

- **Offline product catalog:** bundled JSON records with generic product types, pack-size variants, categories, and search aliases. No QuickCommerceAPI, Blinkit product API, Open Food Facts, or external product API is required for catalog browsing.
- **Top 100 view:** initial catalog shows a category-balanced estimated top 100. Search explores the full bundled dataset.
- **Local product search:** searches names, brands, categories, pack sizes, aliases, and native-script names on the server; category and brand dropdown filters are included.
- **Gemini assistant:** optional natural-language understanding, clarifications, cart and preferences actions. Catalog browse/search still works without Gemini.
- **Voice input:** browser recording can be transcribed through Groq Whisper when configured; the transcript is shown for review before sending.
- **Flexible planning cart:** add catalog products or ordinary custom items, optional brand/pack size, and known price. Unknown prices remain unpriced; cart persists in this browser.
- **Preferences List:** preferences guide the assistant but never add products automatically.
- **No fake checkout:** cart is a planning list only; it does not place orders, take payment, or claim retailer fulfillment.
- **No images/live stock:** the local catalog has no product images, live retailer inventory, or current prices. All unknown prices are null.

## Catalog data

- `data/products.json`: 1,294 product records in the first release.
- `data/categories.json`: 16 categories and their product-type hierarchy.
- Stable IDs, unique product variants, brand/generic distinction, aliases, null prices, and provenance status are included.
- 100 records are ranked as the initial category-balanced catalog; this is estimated general-use relevance, not sales data.
- The 17 brand-labelled records were carried over from the original sample catalog and marked `needs_review`; brand-SKU availability and pack details require source-backed review.
- Most records are generated generic taxonomy entries with meaningful size variants. This is not yet the requested 8,000–10,000 verified SKU coverage. Regional brand breadth and additional language aliases remain incomplete; do not treat generated generic taxonomy as a verified branded SKU.

See [data/README.md](data/README.md) for data provenance and scripts, [catalog-report.json](data/catalog-report.json) for actual metrics, and [catalog-progress.md](data/catalog-progress.md) for completed work and gaps.

## Run locally

```sh
npm install
npm start
```

Open `http://localhost:3000`.

## Docker Compose

```sh
docker compose up --build
```

## Checks and catalog tools

```sh
npm run build
npm test
npm run catalog:validate
npm run catalog:sqlite
```

The SQLite export is optional; the app runs from JSON without a database service. `catalog:sqlite` requires Python 3 with its built-in sqlite3 module and creates `data/products.db`.

## Environment

```env
PORT=3000
GEMINI_API_KEY=
GROQ_API_KEY=
```

The server starts without API keys. Gemini and speech transcription are optional integrations; product browsing and search are local.
