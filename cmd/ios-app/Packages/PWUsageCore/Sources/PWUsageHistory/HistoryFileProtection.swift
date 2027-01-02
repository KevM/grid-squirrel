import Foundation

/// Foreground and background sync share the same files after the first unlock.
enum HistoryFileProtection {
    #if os(iOS)
        static let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    #else
        static let writeOptions: Data.WritingOptions = [.atomic]
    #endif

    static func apply(to url: URL, using fileManager: FileManager) throws {
        #if os(iOS)
            try fileManager.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: url.path
            )
        #endif
    }
}
