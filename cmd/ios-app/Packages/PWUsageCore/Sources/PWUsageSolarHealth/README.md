# PWUsageSolarHealth

The manual layout model, yearly fits, weather inputs, baseline, score and classifier run on
Apple platforms, Linux and in the web Wasm bridge. The pass accepts a cache-free context for
replay. [Core](../PWUsageCore/SolarHealth/README.md) supplies key, read and store closures for
on-device caching. Keep CryptoKit and file access there.

[Tests](../../Tests/PWUsageSolarHealthTests/) include the web parity fixture and an opt-in
ten-year performance check. [Synthetic production](../../Tests/SolarHealthTestSupport/) also
drives the Apple cache tests and degradation backtests.
