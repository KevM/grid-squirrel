enum RatePlanChangeKind: Equatable {
    case publicPlan
    /// Restores the Tesla originals saved for this override's selection.
    case restoreTesla(selectionID: Int, planName: String)
}
