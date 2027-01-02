import PWUsageCore
import SwiftUI

/// The About page. Pushed from Settings, so it has no stack or Done button of
/// its own; the host supplies those.
struct AboutSheet: View {
    /// The solar forecast's weather source, credited here; Smart Shift and Bill credit it where
    /// its data appears.
    static let forecastSource = OpenMeteoProvider.sourceDescriptor

    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let apiOrigin: URL?
    var version = AppVersion()

    private var brandLayout: AnyLayout {
        dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12))
            : AnyLayout(HStackLayout(spacing: 16))
    }

    var body: some View {
        let environment = AboutEnvironment(apiOrigin: apiOrigin)
        List {
            Section {
                brandLayout {
                    Image("BrandSky")
                        .resizable()
                        .scaledToFill()
                        .frame(width: 90, height: 120, alignment: .bottom)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 8) {
                        Text(Brand.name)
                            .font(.title2.weight(.bold))
                        Text(Brand.tagline)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 4)
                if let displayVersion = version.displayString {
                    LabeledContent("Version", value: displayVersion)
                        .textSelection(.enabled)
                }
                LabeledContent("Environment", value: environment.name)
                if let server = environment.server {
                    LabeledContent("Server") {
                        Text(verbatim: server)
                            .multilineTextAlignment(.trailing)
                            .textSelection(.enabled)
                    }
                }
            }
            Section {
                Link(destination: AboutEnvironment.support) {
                    Label("Support", systemImage: "questionmark.circle")
                }
                Link(destination: AboutEnvironment.privacy) {
                    Label("Privacy Policy", systemImage: "hand.raised")
                }
            }
            Section("Data Sources") {
                if let url = Self.forecastSource.attributionURL {
                    Link("Solar forecasts and weather history by Open-Meteo.", destination: url)
                } else {
                    Text("Solar forecasts and weather history by Open-Meteo.")
                }
            }
        }
        .navigationTitle("About")
        .inlineNavigationTitle()
    }
}

#Preview {
    NavigationStack { AboutSheet(apiOrigin: AppConfiguration.debugFallbackAPIOrigin) }
}
