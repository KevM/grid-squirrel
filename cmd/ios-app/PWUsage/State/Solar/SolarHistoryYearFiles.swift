import Foundation

/// Reads and writes one site's year files in a folder.
struct SolarHistoryYearFiles {
    let fileManager: FileManager
    let folder: URL

    /// The calendar year (UTC) whose file holds a day.
    static func year(of dayStart: Date) -> Int {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        return calendar.component(.year, from: dayStart)
    }

    func load() throws -> [SolarHistoryStoredDay] {
        guard fileManager.fileExists(atPath: folder.path) else { return [] }
        let files = try fileManager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .filter { $0.pathExtension == "json" }
        let decoder = JSONDecoder()
        return try files.sorted { $0.lastPathComponent < $1.lastPathComponent }.flatMap { url in
            let file = try decoder.decode(SolarHistoryYearFile.self, from: Data(contentsOf: url))
            guard Int(url.deletingPathExtension().lastPathComponent) == file.year else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return try file.decodedDays()
        }
    }

    /// Rewrites the years that changed and deletes the files of years with no days left.
    func save(_ state: SolarHistoryPersisted) throws {
        let byYear = Dictionary(grouping: state.days) { Self.year(of: $0.dayStart) }
        try fileManager.createDirectory(at: folder, withIntermediateDirectories: true)
        var folderValues = URLResourceValues()
        folderValues.isExcludedFromBackup = true
        var protectedFolder = folder
        try protectedFolder.setResourceValues(folderValues)
        try fileManager.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: folder.path
        )
        let encoder = JSONEncoder()
        for year in state.dirtyYears.sorted() {
            guard let days = byYear[year] else { continue }
            let file = SolarHistoryYearFile(year: year, days: days.sorted { $0.dayStart < $1.dayStart })
            try encoder.encode(file).write(
                to: folder.appendingPathComponent("\(year).json"),
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
            )
        }
        for url in try fileManager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            where url.pathExtension == "json" {
            guard let year = Int(url.deletingPathExtension().lastPathComponent), byYear[year] == nil else { continue }
            try fileManager.removeItem(at: url)
        }
    }
}
