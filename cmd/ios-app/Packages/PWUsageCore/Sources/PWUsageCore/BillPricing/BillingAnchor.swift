/// Calendar-independent billing rules. Calendar and Temporal provide site-local dates,
/// including the actual length of each month and the instant when a day starts.
enum BillingAnchor {
    static func day(_ anchor: Int, inMonthOfLength length: Int) -> Int {
        (1 ... 31).contains(anchor) ? min(anchor, length) : 1
    }

    static func monthOffset(_ anchor: Int, today: Int, daysInMonth: Int) -> Int {
        let boundary = day(anchor, inMonthOfLength: daysInMonth)
        return today < boundary ? -1 : 0
    }
}

#if arch(wasm32) && hasFeature(Embedded)
    @_cdecl("anchorDay") public func anchorDay(_ anchor: Int, _ length: Int) -> Int {
        BillingAnchor.day(anchor, inMonthOfLength: length)
    }

    @_cdecl("monthOffset") public func monthOffset(_ anchor: Int, _ today: Int, _ length: Int) -> Int {
        BillingAnchor.monthOffset(anchor, today: today, daysInMonth: length)
    }
#endif
