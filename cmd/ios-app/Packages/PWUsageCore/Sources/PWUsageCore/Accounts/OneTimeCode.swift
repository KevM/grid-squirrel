import Foundation

/// The six-digit code from the sign-in email, as the owner types it.
public enum OneTimeCode {
    /// Strips spaces and dashes. Returns the digits only when exactly six ASCII digits remain.
    public static func normalized(_ input: String) -> String? {
        let stripped = input.filter { !$0.isWhitespace && $0 != "-" }
        guard stripped.count == 6, stripped.allSatisfy({ ("0" ... "9").contains($0) }) else { return nil }
        return stripped
    }
}
