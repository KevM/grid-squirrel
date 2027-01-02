import CryptoKit
import Foundation

/// The server's solar-system body, kept per account and site so the app can read it offline and
/// send its `ETag` back. One file per scope: `ServerSolarSystem/<sha256(account|site)>.json`.
public actor ServerSolarSystemCache {
    public struct Entry: Codable, Equatable, Sendable {
        /// The response bytes exactly as the server sent them.
        public let body: Data
        public let etag: String?
        public let fetchedAt: Date

        public init(body: Data, etag: String?, fetchedAt: Date) {
            self.body = body
            self.etag = etag
            self.fetchedAt = fetchedAt
        }
    }

    private let directory: URL
    private let fileManager: FileManager
    private var memory: [SolarForecastSiteScope: Entry] = [:]

    /// `seed` fills the in-memory copy at once, for the demo, which has no server to ask.
    public init(
        fileManager: FileManager = .default, directory: URL? = nil,
        seed: [SolarForecastSiteScope: Entry] = [:]
    ) {
        memory = seed
        self.fileManager = fileManager
        self.directory = directory ?? (fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory).appendingPathComponent("ServerSolarSystem", isDirectory: true)
    }

    /// An unreadable file counts as no entry: the next refresh rewrites it.
    public func entry(scope: SolarForecastSiteScope) -> Entry? {
        if let entry = memory[scope] { return entry }
        guard let data = try? Data(contentsOf: fileURL(scope)),
              let entry = try? JSONDecoder().decode(Entry.self, from: data) else { return nil }
        memory[scope] = entry
        return entry
    }

    public func store(_ entry: Entry, scope: SolarForecastSiteScope) throws {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        var directoryValues = URLResourceValues()
        directoryValues.isExcludedFromBackup = true
        var protectedDirectory = directory
        try protectedDirectory.setResourceValues(directoryValues)
        let url = fileURL(scope)
        #if os(iOS)
            try applyProtection(to: directory)
            let options: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
            let options: Data.WritingOptions = [.atomic]
        #endif
        try JSONEncoder().encode(entry).write(to: url, options: options)
        // Atomic replacement has committed. Keep memory aligned with disk even if the metadata below fails.
        memory[scope] = entry
        #if os(iOS)
            try applyProtection(to: url)
        #endif
        var fileValues = URLResourceValues()
        fileValues.isExcludedFromBackup = true
        var protectedFile = url
        try protectedFile.setResourceValues(fileValues)
    }

    /// Marks the entry fresh without touching its body, but only while it still carries `etag`: a
    /// newer body that landed meanwhile must not be overwritten by an older answer.
    @discardableResult
    public func touch(scope: SolarForecastSiteScope, ifEtag etag: String?, at date: Date) throws -> Bool {
        guard let current = entry(scope: scope), current.etag == etag else { return false }
        try store(Entry(body: current.body, etag: current.etag, fetchedAt: date), scope: scope)
        return true
    }

    public func remove(scope: SolarForecastSiteScope) throws {
        memory[scope] = nil
        try? fileManager.removeItem(at: fileURL(scope))
    }

    public func removeAll() throws {
        memory.removeAll()
        guard fileManager.fileExists(atPath: directory.path) else { return }
        try fileManager.removeItem(at: directory)
    }

    #if os(iOS)
        private func applyProtection(to url: URL) throws {
            try fileManager.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: url.path
            )
        }
    #endif

    private func fileURL(_ scope: SolarForecastSiteScope) -> URL {
        let key = "\(scope.accountScopeID)|\(scope.siteID)"
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return directory.appendingPathComponent("\(hash).json")
    }
}
