# Deploying P1b (air and road)

Apply migrations **0034** (`0034_quotes_allow_air.sql`) and then **0035** (`0035_quotes_allow_road.sql`) to the hosted database — owner, one file per call with `scripts/db.sh <file>` — **before** any air or road code runs there: until they are in, `persist_run_outcome` fails the `quotes_version_shape` check on the first AIR, LTL or FTL quote.
