# SolarHealth

Core owns manual layout editing, comparison and the CryptoKit-backed year cache.
[PWUsageSolarHealth](../../PWUsageSolarHealth/README.md) owns the model and calculations.
Solar Health evaluates systems installed by the date it models. The operational forecast uses the
configured layout and shares its geometry defaults with web. The health pass accepts
a cache-free context for Wasm replay. The signed-in app reads the server's classified report and compact house inspection data from the
solar analysis snapshot. Demo and on-device debug runs can still use `SolarHealthCache`.

**App side**

- `PWUsage/State/Solar/SolarHealthModel.swift` and `SolarHealthPass+Run.swift`: running a pass.
- `PWUsage/State/Solar/ManualLayoutEditorModel.swift` handles review and saving. The core layout owns defaults, normalization and validation.
- `PWUsage/Views/SolarSystem/`: the Solar System screens.

Cache and editor tests live in `Tests/PWUsageCoreTests/SolarHealth/`. The ten-year synthetic
budget runs with `run-core-tests.sh --full`. Local degradation backtests need a separate
`PWUSAGE_SOLAR_BACKTEST_DIR`.
