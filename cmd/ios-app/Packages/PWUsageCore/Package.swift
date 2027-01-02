// swift-tools-version: 6.0
import PackageDescription

// Linux runs the portable tests without compiling the Apple-only app targets.
let portableTargets: [Target] = [
    // Preserve the Embedded Swift web build's path to BatteryHoldReservePlan.
    .target(name: "PWUsageBatterySaver", path: "Sources/PWUsageCore/BatteryHold", exclude: ["README.md"]),
    .testTarget(name: "PWUsageBatterySaverTests", dependencies: ["PWUsageBatterySaver"]),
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
    .target(name: "PWUsageDayChart", dependencies: ["PWUsageBilling", "PWUsageSmartShift"], exclude: ["README.md"]),
    .testTarget(name: "PWUsageDayChartTests", dependencies: ["PWUsageDayChart"]),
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
    // Keep just the selected test targets and their transitive dependencies.
    // Unrecognized scopes or dependency forms fall back to the full package.
    func selectedTargets(_ scope: String, from targets: [Target]) -> [Target] {
        let names = [
            "battery": "PWUsageBatterySaverTests",
            "billing": "PWUsageBillingTests", "savings": "PWUsageSavingsTests",
            "layout": "PWUsageSolarLayoutTests", "forecast": "PWUsageSolarForecastTests",
            "health": "PWUsageSolarHealthTests", "shift": "PWUsageSmartShiftTests", "day": "PWUsageDayChartTests"
        ]
        let suites = scope.split(separator: ",")
        var pending = suites.compactMap { names[String($0)] }
        guard !pending.isEmpty, pending.count == suites.count else { return targets }
        var selected = Set<String>()
        while let name = pending.popLast() {
            guard selected.insert(name).inserted else { continue }
            guard let target = targets.first(where: { $0.name == name }) else { return targets }
            for dependency in target.dependencies {
                guard case let .byNameItem(name, _) = dependency else { return targets }
                pending.append(name)
            }
        }
        return targets.filter { selected.contains($0.name) }
    }

    if let scope = Context.environment["PWUSAGE_PORTABLE_SCOPE"], scope != "all" {
        package.targets = selectedTargets(scope, from: portableTargets)
    }
#else
    package.products.append(.library(name: "PWUsageCore", targets: ["PWUsageCore"]))
    package.targets += [
        .target(
            name: "PWUsageCore",
            dependencies: [
                "PWUsageBatterySaver", "PWUsageBilling", "PWUsageDayChart", "PWUsageSavings", "PWUsageSmartShift",
                "PWUsageSolarLayout", "PWUsageSolarHealth", "PWUsageSolarForecast"
            ],
            // Each domain folder's README guides contributors; list a new domain's here too.
            exclude: [
                "Accounts/README.md",
                "BatteryHold",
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
