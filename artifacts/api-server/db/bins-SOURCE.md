# Card BIN reference data

The bundled `bins.csv` file comes from [Techbuddie-Solutions/binlist-data](https://github.com/Techbuddie-Solutions/binlist-data).

- License: CC BY 4.0
- Fields used by the app: six-digit BIN, network, funding type, card tier, issuing institution, and issuing country
- This is public aggregated reference data. It is not exhaustive, is not licensed from a card network, and can contain stale or missing records.
- The API loads this file into the local `card_bin_reference` table. No runtime lookup API is used.