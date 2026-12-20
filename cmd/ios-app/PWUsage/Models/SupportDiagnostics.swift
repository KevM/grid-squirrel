import Foundation

struct SupportDiagnostics {
    private(set) var report: String?

    mutating func preview(version: AppVersion, system: OperatingSystemVersion) {
        let app = Self.releaseNumber(version.displayString) ?? "Unknown"
        report = """
        Grid Squirrel for iOS and iPadOS
        App version: \(app)
        OS version: \(system.majorVersion).\(system.minorVersion).\(system.patchVersion)
        """
    }

    mutating func cancel() {
        report = nil
    }

    // Only accept numeric release components, never arbitrary bundle text.
    private static func releaseNumber(_ value: String?) -> String? {
        guard let value, value.utf8.count <= 27 else { return nil }
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count <= 4, parts.allSatisfy({ part in
            (1 ... 6).contains(part.utf8.count) && part.utf8.allSatisfy { (48 ... 57).contains($0) }
        }) else { return nil }
        return value
    }
}
