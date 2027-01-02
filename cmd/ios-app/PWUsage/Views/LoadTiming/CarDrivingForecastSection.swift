import PWUsageCore
import SwiftUI

/// Calendar-driven driving forecast fields nested inside `ProfileEditorSheet` for EV jobs.
struct CarDrivingForecastSection: View {
    @Environment(\.locale) private var locale
    @Binding var settings: CarLoadSettings
    @Binding var efficiencyValid: Bool
    @State private var unit: EfficiencyUnit = .miPerKwh
    @State private var fields = DrivingForecastDraft()

    var body: some View {
        Section("Calendar Driving Forecast") {
            unitPicker
            efficiencyRow
            if !efficiencyValid {
                Text("Check your driving efficiency and unit, or clear the field to use the estimate.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            presetRow
            chargingEfficiencyStepper
            tagsField
            Toggle("Default car for untagged calendar events", isOn: defaultCarBinding)
            comfortFloorStepper
            dailyBaselineStepper
        }
        .onAppear { fields.sync(from: settings, unit: unit, locale: locale) }
    }

    private var unitPicker: some View {
        Picker("Efficiency unit", selection: $unit) {
            ForEach(EfficiencyUnit.allCases, id: \.self) { option in
                Text(option.shortLabel).tag(option)
            }
        }
        .onChange(of: unit) { _, newUnit in
            fields.changeUnit(to: newUnit, locale: locale, efficiencyValid: &efficiencyValid, settings: &settings)
        }
    }

    // Formatting a preset or switching units must not round the saved value.
    private var efficiencyBinding: Binding<String> {
        Binding(get: { fields.efficiencyText }, set: { raw in
            fields.efficiencyText = raw
            efficiencyValid = DrivingForecastDraft.applyEfficiency(raw, unit: unit, locale: locale, to: &settings)
        })
    }

    private var efficiencyRow: some View {
        HStack {
            Text("Driving efficiency")
            Spacer(minLength: 8)
            TextField("Optional", text: efficiencyBinding)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                .frame(maxWidth: 96)
            Text(unit.shortLabel).foregroundStyle(.secondary)
        }
    }

    private var presetRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(CarDrivingUnits.presets) { preset in
                    let display = DrivingForecastDraft.formatDecimal(
                        CarDrivingUnits.fromMiPerKwh(preset.efficiencyMiPerKwh, unit: unit),
                        fractionDigits: unit.fractionDigits, locale: locale
                    )
                    Button("\(preset.label) (~\(display))") {
                        efficiencyValid = true
                        settings.setDrivingEfficiency(preset.efficiencyMiPerKwh)
                        fields.efficiencyText = display
                    }
                    .font(.caption)
                    .buttonStyle(.bordered)
                }
            }
        }
    }

    private var chargingEfficiencyStepper: some View {
        let pctBinding = Binding<Double>(
            get: { ((settings.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency) * 100).rounded() },
            set: { settings.chargingEfficiency = min(1.0, max(0.5, $0 / 100.0)) }
        )
        return Stepper(value: pctBinding, in: 50 ... 100, step: 5) {
            HStack {
                Text("Charging efficiency")
                Spacer()
                Text("\(Int(pctBinding.wrappedValue))%")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var tagsField: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField("Calendar #tags (e.g. #modely, #commute)", text: $fields.tagsText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .onChange(of: fields.tagsText) { _, raw in
                    fields.updateTags(raw, settings: &settings)
                }
            if let tagError = fields.tagError {
                Text(tagError).font(.caption).foregroundStyle(.red)
            }
        }
    }

    private var comfortFloorStepper: some View {
        let floorBinding = Binding<Double>(
            get: { settings.comfortFloorPct ?? CarLoadSettings.defaultComfortFloorPct },
            set: { settings.comfortFloorPct = $0 }
        )
        return Stepper(value: floorBinding, in: 0 ... 90, step: 5) {
            HStack {
                Text("Comfort floor")
                Spacer()
                Text("\(Int(floorBinding.wrappedValue))%")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var dailyBaselineStepper: some View {
        let baselineBinding = Binding<Double>(
            get: { settings.dailyBaselineMiles ?? CarLoadSettings.defaultDailyBaselineMiles },
            set: { settings.dailyBaselineMiles = $0 }
        )
        return Stepper(value: baselineBinding, in: 0 ... 500, step: 5) {
            HStack {
                Text("Daily baseline miles")
                Spacer()
                Text("\(Int(baselineBinding.wrappedValue)) mi/day")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var defaultCarBinding: Binding<Bool> {
        Binding(
            get: { settings.isDefaultCalendarCar ?? false },
            set: { settings.isDefaultCalendarCar = $0 }
        )
    }
}
