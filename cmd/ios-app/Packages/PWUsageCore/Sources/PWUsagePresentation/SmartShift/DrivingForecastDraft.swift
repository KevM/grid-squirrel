import Foundation
import PWUsageCore

/// Raw text can be incomplete. Only valid edits replace the stored efficiency or tags.
struct DrivingForecastDraft {
    var efficiencyText = ""
    var tagsText = ""
    var tagError: String?

    mutating func changeUnit(to newUnit: EfficiencyUnit, locale: Locale,
                             efficiencyValid: inout Bool, settings: inout CarLoadSettings) {
        if !efficiencyValid {
            efficiencyValid = Self.applyEfficiency(efficiencyText, unit: newUnit, locale: locale, to: &settings)
            return
        }
        guard let miPerKwh = settings.efficiencyMiPerKwh else {
            efficiencyText = ""
            return
        }
        let converted = CarDrivingUnits.fromMiPerKwh(miPerKwh, unit: newUnit)
        efficiencyText = Self.formatDecimal(converted, fractionDigits: newUnit.fractionDigits, locale: locale)
    }

    mutating func updateTags(_ raw: String, settings: inout CarLoadSettings) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            settings.calendarTags = []
            tagError = nil
        } else if let parsed = CarDrivingUnits.parseTags(from: trimmed) {
            settings.calendarTags = parsed
            tagError = nil
        } else {
            tagError = "Tags may use only letters, numbers, - and _."
        }
    }

    mutating func sync(from settings: CarLoadSettings, unit: EfficiencyUnit, locale: Locale) {
        if let miPerKwh = settings.efficiencyMiPerKwh {
            efficiencyText = Self.formatDecimal(
                CarDrivingUnits.fromMiPerKwh(miPerKwh, unit: unit),
                fractionDigits: unit.fractionDigits, locale: locale
            )
        } else {
            efficiencyText = ""
        }
        tagsText = (settings.calendarTags ?? []).map { "#\($0)" }.joined(separator: " ")
    }

    static func applyEfficiency(
        _ raw: String, unit: EfficiencyUnit, locale: Locale, to settings: inout CarLoadSettings
    ) -> Bool {
        if raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            settings.setDrivingEfficiency(nil)
            return true
        }
        guard let numeric = parseDecimal(raw, locale: locale),
              let value = CarDrivingUnits.toMiPerKwh(numeric, unit: unit) else { return false }
        settings.setDrivingEfficiency(value)
        return true
    }

    static func formatDecimal(
        _ value: Double,
        fractionDigits: Int,
        locale: Locale = .current
    ) -> String {
        value.formatted(
            .number
                .grouping(.never)
                .precision(.fractionLength(0 ... fractionDigits))
                .locale(locale)
        )
    }

    static func parseDecimal(_ raw: String, locale: Locale = .current) -> Double? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        guard trimmed.allSatisfy({ $0.isNumber || $0 == "." || String($0) == locale.decimalSeparator }) else {
            return nil
        }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .decimal
        formatter.usesGroupingSeparator = false
        if let number = formatter.number(from: trimmed) {
            return number.doubleValue
        }
        return Double(trimmed)
    }
}
