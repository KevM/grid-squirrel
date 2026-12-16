import SwiftUI

/// Shown when the account's email is not confirmed yet.
struct ConfirmEmailView: View {
    @StateObject private var model: EmailCodeModel

    init(model: @autoclosure @escaping () -> EmailCodeModel) {
        _model = StateObject(wrappedValue: model())
    }

    var body: some View {
        AccountGateScaffold(
            title: "Confirm your email",
            subtitle: "Confirm an email address to keep using \(Brand.name). We'll send you a code."
        ) {
            EmailCodeView(model: model, emailButtonTitle: "Send code")
        }
    }
}
