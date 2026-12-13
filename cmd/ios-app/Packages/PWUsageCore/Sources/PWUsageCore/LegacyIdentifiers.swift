/// Identifiers that keep the pre-rename "pwusage" value on purpose. They are not
/// user-facing; the `legacy_brand_name` lint rule excludes this file so the bare
/// literal lives in exactly one place. Shared/ reaches them through `Brand`.
public enum LegacyIdentifiers {
    /// The custom URL scheme (`pwusage://`), registered in Info.plist.
    public static let urlScheme = "pwusage"
    /// The caches folder name used when no app group container is available.
    public static let cacheFolderName = "pwusage"
}
