import AppIntents
import SwiftUI
import WidgetKit

struct BatteryHoldControlConfiguration: ControlConfigurationIntent {
    static let title: LocalizedStringResource = "Grid Squirrel Battery Saver"
    @Parameter(title: "Site") var site: BatteryHoldControlSite?
    static var parameterSummary: some ParameterSummary { Summary("Open Battery Saver for \(\.$site)") }
}

struct BatteryHoldControlProvider: AppIntentControlValueProvider {
    func previewValue(configuration: BatteryHoldControlConfiguration) -> BatteryHoldControlSite {
        configuration.site ?? BatteryHoldControlSite(id: "", name: "Choose a site")
    }
    func currentValue(configuration: BatteryHoldControlConfiguration) async throws -> BatteryHoldControlSite {
        guard let site = configuration.site else { return previewValue(configuration: configuration) }
        return BatteryHoldControlSiteStore.authorizedSites().first { $0.id == site.id }
            ?? BatteryHoldControlSite(id: site.id, name: "Saved site")
    }
}

struct BatteryHoldControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        AppIntentControlConfiguration(kind: BatteryHoldControlIdentity.kind,
                                      provider: BatteryHoldControlProvider()) { site in
            ControlWidgetButton(action: OpenBatteryHoldIntent(site: site)) {
                // Control Center draws the resting tile from this label.
                Label(Brand.name, systemImage: BatteryHoldControlIdentity.symbolName)
            } actionLabel: { _ in
                Text(site.name)
            }
        }
        .displayName("\(Brand.name) Battery Saver")
        .description("""
        Keeps a big job, like charging the car, from running down your Powerwall. \
        Opens \(Brand.name) to turn Battery Saver on or off. Sign in to the app first to choose a site.
        """)
        .promptsForUserConfiguration()
    }
}
