import Foundation

struct SmartShiftTimelineState {
    var selected: String?
    var folded: Set<String> = []

    mutating func restore(day: String, key: String) {
        folded.remove(day)
        selected = key
    }

    mutating func select(_ key: String) { selected = selected == key ? nil : key }

    mutating func fold(_ day: String, keys: [String]) {
        if folded.remove(day) == nil {
            folded.insert(day)
            if let selected, keys.contains(selected) { self.selected = nil }
        }
    }

    mutating func reconcile(keys: [String]) {
        if let selected, !keys.contains(selected) { self.selected = nil }
    }
}
