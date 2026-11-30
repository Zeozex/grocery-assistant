# Catalog progress — first release

## Current validated snapshot

- Unique product records: **1,294**
- Unique stable IDs: **1,294**
- Generic records: **1,277**
- Brand-labelled records: **17** across **15 brand names**
- Regional-relevance tagged records: **57**
- Language-name maps: **27 records**
- Additional alias records: **73**
- Needs review: **73**
- Verified branded SKU records: **0**
- Prices known: **0** (all prices are null)
- Top 100: **100**, category-balanced across all 16 categories
- Images and live stock: **none**

The top-100 rank is an estimated general-use ranking, not actual sales data. Regional labels describe editorial product-type relevance only; they do not establish local stock or official availability.

## Completed in this release

- Removed QuickCommerceAPI/Blinkit provider integration, environment variable, provider modules, product routes, and retailer catalog UI.
- Added bundled JSON catalog and category hierarchy.
- Added local catalog product/category/search endpoints and an offline-first catalog view.
- Added brand/pack-size-aware search, stable IDs, generic/brand distinction, regional aliases and metadata where present.
- Added import, validation, and optional SQLite build scripts.
- Added tests and CI steps for app syntax, catalog validation, and SQLite generation.
- Preserved cart, custom items, preferences, voice flow, and no-fake-checkout behavior.

## Remaining work

1. Expand the dataset with source-backed batches toward 8,000–10,000 meaningful records.
2. Verify branded product names, exact pack sizes, and brand/category combinations against official/public catalogs.
3. Expand state-level and local brands without fabricating brand coverage.
4. Add more accurate multilingual names and aliases across all major Indian languages.
5. Improve provenance and source licensing notes for each imported batch.
6. Execute the full repository CI and browser smoke tests before claiming deployment is fully verified.
