import PWUsageCore

struct FullHistoryAccessoryContent: Equatable {
    let kind: FullHistoryAccessoryKind
    let detail: String

    var title: String {
        switch kind {
        case .offer: "Load your full history"
        case .loading: "Loading history"
        case .done: "Full history loaded"
        }
    }

    var accessibilityLabel: String { detail.isEmpty ? title : title + ". " + detail }

    init?(access: HistoryAccess, installed: String?, isOfferDismissed: Bool, finishNotice: FullHistoryFinishNotice?) {
        guard let kind = FullHistoryAccessoryKind.resolve(
            access, isOfferDismissed: isOfferDismissed, finishNotice: finishNotice
        ) else { return nil }
        self.kind = kind
        detail = kind == .done
            ? finishNotice?.text ?? ""
            : FullHistoryPresentation(access: access, installed: installed).accessoryDetail
    }
}

struct FullHistoryRow {
    let copy: FullHistoryPresentation
    let statusLine: String
    let showsProgress: Bool

    init(access: HistoryAccess, installed: String?, notice: FullHistoryFinishNotice?) {
        copy = FullHistoryPresentation(access: access, installed: installed)
        statusLine = notice?.text ?? copy.statusLine
        showsProgress = access.state == .loading && copy.action == nil && notice == nil
    }
}

extension FullHistoryPresentation.Action {
    var title: String {
        switch self {
        case .load: "Load History"
        case .reconnectTesla: "Reconnect Tesla"
        case .addRatePlan: "Add Rate Plan"
        }
    }
}
