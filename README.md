# Grocery Voice Assistant

A voice-first AI grocery shopping assistant for India built with Node.js, Express, Gemini, Groq Whisper, Open Food Facts, Open Prices, and QuickCommerceAPI.

## Features
- **QuickCommerceAPI Live Search**: Searches one selected quick-commerce platform (`BlinkIt`, `Zepto`, `Swiggy`, `BigBasket`, `DMart`, `JioMart`, `Minutes`) using your configured delivery coordinates (`lat`, `lon`) for live prices, stock status, ETAs, and product links.
- **Open Food Facts & Open Prices**: Fast primary/fallback product lookup with non-blocking crowdsourced price enrichment.
- **Gemini Assistant**: Natural-language cart management, serving-size scaling, budget carts, and Kitchen Preferences editing (server-side `@google/genai`).
- **Groq Whisper Speech-to-Text**: Browser `MediaRecorder` capture transcribed server-side with `whisper-large-v3` and placed into the input box for review before sending.
- **Explicit Cart Confirmation**: Search results never auto-add to the cart; additions are confirmed only after the cart state updates, showing the product and price added.
- **Zero-Key Startup**: Starts cleanly without any API keys configured and falls back to Open Food Facts + the 16-item demo catalogue with clear setup messages when keys are missing.

## Environment Variables
Copy `.env.example` to `.env` and fill in any keys you want enabled (all keys stay server-side):

```env
PORT=3000
GEMINI_API_KEY=
GROQ_API_KEY=
QUICKCOMMERCE_API_KEY=
```

## Run Locally
```bash
npm install
npm start
```
Open `http://localhost:3000`.

## Run with Docker Compose
```bash
docker compose up --build
```
The app runs on exposed port `3000` (`http://localhost:3000`).

## Scripts
- `npm run build` — syntax checks all server and provider modules
- `npm run lint` — syntax checks all server and provider modules
