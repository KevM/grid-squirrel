import Foundation
import PWUsageCore

/// The actor serializes access. This archive owns cache publication, legacy migration,
/// storage paths and removal for metadata, per-year readings and settled-year versions.
struct SolarHistoryArchive {
    private let directory: URL
    private let fileManager: FileManager
    private var cache: [SolarForecastSiteScope: SolarHistoryPersisted] = [:]

    init(fileManager: FileManager = .default, directory customDirectory: URL? = nil) {
        self.fileManager = fileManager
        directory = customDirectory ?? (fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory).appendingPathComponent("SolarHistory", isDirectory: true)
    }

    mutating func remove(scope: SolarForecastSiteScope) throws {
        cache.removeValue(forKey: scope)
        for url in [fileURL(scope), yearFileMarksURL(scope)] where fileManager.fileExists(atPath: url.path) {
            try fileManager.removeItem(at: url)
        }
        let days = daysDirectory(scope)
        if fileManager.fileExists(atPath: days.path) { try fileManager.removeItem(at: days) }
    }

    mutating func removeAll() throws {
        cache.removeAll()
        if fileManager.fileExists(atPath: directory.path) { try fileManager.removeItem(at: directory) }
    }

    mutating func load(_ scope: SolarForecastSiteScope) throws -> SolarHistoryPersisted {
        if let state = cache[scope] { return state }
        let url = fileURL(scope)
        guard fileManager.fileExists(atPath: url.path) else { return SolarHistoryPersisted() }
        var state = try JSONDecoder().decode(SolarHistoryPersisted.self, from: Data(contentsOf: url))
        if state.days.isEmpty {
            state.days = try yearFiles(scope).load()
        } else {
            // Written before per-year files: every year moves to its own file on the next save.
            state.dirtyYears = Set(state.days.map { SolarHistoryYearFiles.year(of: $0.dayStart) })
        }
        cache[scope] = state
        return state
    }

    private func yearFiles(_ scope: SolarForecastSiteScope) -> SolarHistoryYearFiles {
        SolarHistoryYearFiles(fileManager: fileManager, folder: daysDirectory(scope))
    }

    mutating func save(_ state: inout SolarHistoryPersisted, scope: SolarForecastSiteScope) throws {
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
        var directoryValues = URLResourceValues()
        directoryValues.isExcludedFromBackup = true
        var protectedDirectory = directory
        try protectedDirectory.setResourceValues(directoryValues)
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: directory.path
        )
        // Year files first: a store still in the older format keeps its days in the state file
        // until that file is replaced, so an interrupted save only repeats the move.
        try yearFiles(scope).save(state)
        try JSONEncoder().encode(state).write(
            to: fileURL(scope),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        )
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: fileURL(scope).path
        )
        var fileValues = URLResourceValues()
        fileValues.isExcludedFromBackup = true
        var protectedFile = fileURL(scope)
        try protectedFile.setResourceValues(fileValues)
        state.dirtyYears.removeAll()
        cache[scope] = state
    }

    private func fileURL(_ scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent("\(scope.storageHash).json")
    }

    /// Which server year files were merged (`SolarHistoryStore+YearFiles.swift`). v2 keeps only final days.
    private func yearFileMarksURL(_ scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent("\(scope.storageHash)-year-files-v2.marks")
    }

    /// A site's per-year day files, inside the store's directory so removing the directory removes them.
    private func daysDirectory(_ scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent("\(scope.storageHash)-days", isDirectory: true)
    }

    func marks(for scope: SolarForecastSiteScope) throws -> [Int: SolarHistoryYearFileMark] {
        let url = yearFileMarksURL(scope)
        guard fileManager.fileExists(atPath: url.path) else { return [:] }
        return try JSONDecoder().decode([Int: SolarHistoryYearFileMark].self, from: Data(contentsOf: url))
    }

    func record(_ mark: SolarHistoryYearFileMark, year: Int, for scope: SolarForecastSiteScope) throws {
        var saved = try marks(for: scope)
        saved[year] = mark
        try JSONEncoder().encode(saved).write(
            to: yearFileMarksURL(scope), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
