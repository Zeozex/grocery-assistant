# Local Indian Everyday Products Catalog

The app uses `data/products.json` as its bundled, offline-first catalog. No retailer product API, API key, product images, live price, or availability is required.

## Data files

- `products.json`: product variants and search metadata.
- `categories.json`: 16-category hierarchy and product type taxonomy.
- Product IDs are stable slugs derived from product name, brand (if known), and pack size.
- Unknown prices are `null`.
- `generated_taxonomy` means a generic product type/size record was created from the curated taxonomy; it is not a verified brand listing.
- Brand entries were carried forward from the original demo catalog and are marked `needs_review`; they are not claims about current stock or exact official SKU details.
- The initial view contains 100 category-balanced generic records ranked by estimated general-use relevance, not sales data. The ranking includes 6–7 records per category across all 16 categories.

## Build SQLite (optional)

The runtime works directly from JSON. To generate a local SQLite file for inspection or future indexed search, run:

```sh
npm run catalog:sqlite
```

This requires Python 3 with the built-in sqlite3 module. It creates `data/products.db` and indexes product name, brand, category, subcategory, rank, plus an FTS5 search table.

## Validate

```sh
npm run catalog:validate
```

Validation checks IDs, category references, null prices, duplicates, provenance status, and the exact top-100 rank set.

## Current dataset scope

Current count: 1,295 unique product records; 1,278 generic records; 17 brand-labelled records across 15 brand names; 58 regional-relevance tagged records; 27 records with language-name maps; 73 records marked `needs_review`. All 1,295 prices are null. These counts describe the committed first release.

This is a first validated offline release, not a claim that 8,000–10,000 verified Indian SKUs have been assembled. The seed emphasizes useful generic product types and common pack-size variants. Branded regional SKU coverage and language-specific aliases need further source-backed batches. No generated entry should be represented as verified brand availability.
