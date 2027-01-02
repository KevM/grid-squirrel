/// Where a balance sits on the Billing and Smart Shift charts. They read like a bill: using more
/// grid energy moves the line up toward cost, an export cushion sits below zero, and zero is the goal.
enum EnergyBalanceAxis {
    /// Net grid energy is already positive for an import gap.
    static func position(forNetGrid netGridKwh: Double) -> Double { netGridKwh }
    /// A bank is positive when banked, so it plots below zero.
    static func position(forBank bankKwh: Double) -> Double { -bankKwh }
    static func plotsHigher(bank: Double, than other: Double) -> Bool {
        position(forBank: bank) >= position(forBank: other)
    }
}
