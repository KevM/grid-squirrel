// swift-tools-version: 6.0
import PackageDescription

// Linux runs the portable tests without compiling the Apple-only app targets.
let portableTargets: [Target] = [
    .target(name: "PWUsageCalendar", exclude: ["README.md"]),
    .target(name: "PWUsageBilling", dependencies: ["PWUsageCalendar"], exclude: ["README.md"]),
    .testTarget(name: "PWUsageBillingTests", dependencies: ["PWUsageBilling"]),
    .target(name: "PWUsageSavings", dependencies: ["PWUsageBilling"], exclude: ["README.md"]),
    .target(name: "SavingsTestSupport", dependencies: ["PWUsageBilling"], path: "Tests/SavingsTestSupport"),
    .testTarget(
        name: "PWUsageSavingsTests",
        dependencies: ["PWUsageSavings", "SavingsTestSupport"],
        resources: [.copy("Fixtures")]
    ),
    .target(name: "PWUsageSolarLayout", dependencies: ["PWUsageCalendar"], exclude: ["README.md"]),
    .target(name: "PWUsageSolarForecast", dependencies: ["PWUsageSolarLayout"], exclude: ["README.md"]),
    .testTarget(name: "PWUsageSolarForecastTests", dependencies: ["PWUsageSolarForecast"]),
    .target(name: "PWUsageSmartShift", dependencies: ["PWUsageSolarForecast"], exclude: ["README.md"]),
    .testTarget(name: "PWUsageSmartShiftTests", dependencies: ["PWUsageSmartShift"]),
    .target(name: "PWUsageSolarHealth", dependencies: ["PWUsageSolarLayout"], exclude: ["README.md"]),
    .target(name: "SolarHealthTestSupport", dependencies: ["PWUsageSolarHealth"], path: "Tests/SolarHealthTestSupport"),
    .testTarget(
        name: "PWUsageSolarHealthTests",
        dependencies: ["PWUsageSolarHealth", "SolarHealthTestSupport"],
        resources: [.copy("Fixtures")]
    ),
    .testTarget(
        name: "PWUsageSolarLayoutTests",
        dependencies: ["PWUsageSolarLayout"],
        resources: [.copy("Fixtures")]
    )
]

let package = Package(
    name: "PWUsageCore",
    platforms: [
        .iOS(.v18),
        .macOS(.v15)
    ],
    targets: portableTargets
)

#if os(Linux)
    // Swift test filters still compile every suite. Omit unaffected targets on PRs.
    if let scope = Context.environment["PWUSAGE_PORTABLE_SCOPE"], scope != "all" {
        let suites = scope.split(separator: ",")
        if !suites.contains("savings") {
            package.targets.removeAll { $0.name.hasPrefix("PWUsageSavings") || $0.name == "SavingsTestSupport" }
        }
        if !suites.contains("billing") {
            package.targets.removeAll { $0.name == "PWUsageBillingTests" }
            if !suites.contains("savings") {
                package.targets.removeAll { $0.name == "PWUsageBilling" }
            }
        }
        if !suites.contains("health") {
            package.targets.removeAll { $0.name.contains("SolarHealth") }
        }
        if !suites.contains("shift") {
            package.targets.removeAll { $0.name.hasPrefix("PWUsageSmartShift") }
        }
        if !suites.contains("forecast") {
            package.targets.removeAll { $0.name == "PWUsageSolarForecastTests" }
            if !suites.contains("shift") {
                package.targets.removeAll { $0.name == "PWUsageSolarForecast" }
            }
        }
        if !suites.contains("layout") {
            package.targets.removeAll { $0.name == "PWUsageSolarLayoutTests" }
            if !suites.contains("health"), !suites.contains("forecast"), !suites.contains("shift") {
                package.targets.removeAll { $0.name == "PWUsageSolarLayout" }
            }
        }
    }
#else
    package.products.append(.library(name: "PWUsageCore", targets: ["PWUsageCore"]))
    package.targets += [
        .target(
            name: "PWUsageCore",
            dependencies: [
                "PWUsageBilling", "PWUsageSavings", "PWUsageSmartShift",
                "PWUsageSolarLayout", "PWUsageSolarHealth", "PWUsageSolarForecast"
            ],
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
            dependencies: [
                "PWUsageCore", "PWUsagePresentation", "PWUsageHistory",
                "PWUsageSolarHealth", "SolarHealthTestSupport", "PWUsageSavings", "SavingsTestSupport"
            ],
            resources: [
                .copy("Fixtures")
            ]
        )
    ]
#endif
