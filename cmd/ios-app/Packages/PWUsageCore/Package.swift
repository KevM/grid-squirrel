// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PWUsageCore",
    platforms: [
        .iOS(.v18),
        .macOS(.v15)
    ],
    products: [
        .library(
            name: "PWUsageCore",
            targets: ["PWUsageCore"]
        )
    ],
    targets: [
        .target(
            name: "PWUsageCore",
            // Each domain folder's README guides contributors; list a new domain's here too.
            exclude: [
                "Accounts/README.md",
                "BatteryHold/README.md",
                "BillPricing/README.md",
                "DayChart/README.md",
                "EvCalendar/README.md",
                "LoadTiming/README.md",
                "Savings/README.md",
                "SharedModels/README.md",
                "SiteCountry/README.md",
                "SolarForecast/README.md",
                "SolarHealth/README.md",
                "SolarLayout/README.md"
            ]
        ),
        // App-owned Foundation code, compiled directly into PWUsage by XcodeGen.
        // No second library product or UI framework dependency is needed to test it.
        .target(name: "PWUsagePresentation", dependencies: ["PWUsageCore"]),
        // The app compiles these same internal sources. No public storage API is required.
        .target(name: "PWUsageHistory", dependencies: ["PWUsageCore"]),
        .testTarget(
            name: "PWUsageCoreTests",
            dependencies: ["PWUsageCore", "PWUsagePresentation", "PWUsageHistory"],
            resources: [
                .copy("Fixtures")
            ]
        )
    ]
)
