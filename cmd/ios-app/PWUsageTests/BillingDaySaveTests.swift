@testable import PWUsage
import SwiftUI
import Testing
import UIKit

@Suite("Saving the bill start day")
@MainActor
struct BillingDaySaveTests {
    @Test("The day picker can't be cancelled or swiped away until the save finishes", arguments: [true, false])
    func staysUntilSaved(succeeds: Bool) async throws {
        let gate = Gate()
        let saving = BillingDaySaving()
        let sheet = UIHostingController(rootView: NavigationStack {
            BillingDaySettingsView(day: 14, save: { _ in }, saving: saving)
        })
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.windowScene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        window.rootViewController = UIViewController()
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.rootViewController?.present(sheet, animated: false)
        try await eventually { Self.cancelItem(in: sheet)?.isEnabled == true }
        #expect(!sheet.isModalInPresentation)

        var finished = false
        let save = Task {
            finished = await saving.run(day: 3) { _ in
                await gate.wait()
                if !succeeds { throw URLError(.notConnectedToInternet) }
            }
        }
        try await eventually { sheet.isModalInPresentation }
        // Earlier versions draw the button in a custom view, so its bar item always reads as enabled.
        if #available(iOS 26, *) {
            try await eventually { Self.cancelItem(in: sheet)?.isEnabled == false }
        }

        gate.open()
        await save.value
        #expect(finished == succeeds)
        #expect(saving.failed == !succeeds)
        #expect(saving.savedDay == (succeeds ? 3 : nil))
        try await eventually { !sheet.isModalInPresentation }
    }

    private static func cancelItem(in controller: UIViewController) -> UIBarButtonItem? {
        if let item = (controller.navigationItem.leadingItemGroups + controller.navigationItem.trailingItemGroups)
            .flatMap(\.barButtonItems).first { return item }
        return controller.children.lazy.compactMap { cancelItem(in: $0) }.first
    }
}

@MainActor
private final class Gate {
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var isOpen = false

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    func open() {
        isOpen = true
        waiters.forEach { $0.resume() }
        waiters = []
    }
}
