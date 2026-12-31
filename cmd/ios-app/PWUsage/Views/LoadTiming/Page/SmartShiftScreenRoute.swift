import Foundation

/// Which page the Smart Shift screen shows. The loading page is only for what is still coming: with no bill and
/// none on its way (the bill is unavailable) the screen says so instead. Every wait, for the jobs, the bill or the
/// open job's answer, is the one loading page, so it keeps its place and its clock until the answer lands.
enum SmartShiftScreenRoute: Equatable {
    case jobsUnavailable, loading, noJobs, page, noResponse

    /// Where the open job's pass stands: not worked out (no bill yet), worked out but its answer still coming,
    /// or answered.
    enum Pass: Equatable {
        case missing, waiting, answered
    }

    static func resolve(jobsUnavailable: Bool, jobsLoading: Bool, hasJob: Bool, pass: Pass,
                        billUnavailable: Bool, timelinePending: Bool = false) -> SmartShiftScreenRoute {
        if jobsUnavailable { return .jobsUnavailable }
        if jobsLoading { return .loading }
        if !hasJob { return .noJobs }
        switch pass {
        case .answered: return timelinePending ? .loading : .page
        case .waiting: return .loading
        case .missing: return billUnavailable ? .noResponse : .loading
        }
    }
}
