/// Where a balance sits on the Billing and Smart Shift charts. They read like a bill: using more
/// grid energy moves the line up toward cost, an export cushion sits below zero, and zero is the goal.
public enum EnergyBalanceAxis {
    /// Net grid energy is already positive for an import gap.
    public static func position(forNetGrid netGridKwh: Double) -> Double { netGridKwh }
    /// A bank is positive when banked, so it plots below zero.
    public static func position(forBank bankKwh: Double) -> Double { -bankKwh }
    public static func plotsHigher(bank: Double, than other: Double) -> Bool {
        position(forBank: bank) >= position(forBank: other)
    }
}
