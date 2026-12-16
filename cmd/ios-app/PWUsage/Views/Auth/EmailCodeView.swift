import SwiftUI

/// The email field, then the code field, shared by sign-in and confirm-email.
struct EmailCodeView: View {
    @ObservedObject var model: EmailCodeModel
    let emailButtonTitle: String

    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 12) {
            if let message = model.message {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.red)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            switch model.step {
            case .enterEmail: emailStep
            case .enterCode, .done: codeStep
            }
        }
        .onChange(of: model.message) { _, text in
            if let text { AccessibilityNotification.Announcement(text).post() }
        }
    }

    private var emailStep: some View {
        VStack(spacing: 12) {
            TextField("Email", text: $model.email)
                .textContentType(.emailAddress)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.send)
                .onSubmit { Task { await model.sendCode() } }
                .emailFieldStyle()
            Button { Task { await model.sendCode() } } label: {
                Text(emailButtonTitle).font(.headline).frame(maxWidth: .infinity, minHeight: 44)
            }
            .emphasisProminentButton()
            .disabled(model.isWorking || model.email.isEmpty)
        }
    }

    private var codeStep: some View {
        VStack(spacing: 12) {
            Text("Enter the 6-digit code we emailed you.")
                .font(.subheadline)
                .multilineTextAlignment(.center)
            TextField("Code", text: $model.code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .focused($focused)
                .emailFieldStyle()
                .onChange(of: model.code) { Task { await model.codeChanged() } }
                .onAppear { focused = true }
            if model.isWorking { ProgressView() }
            if model.canRetryCode {
                Button("Try again") { Task { await model.retryCode() } }
                    .frame(minHeight: 44)
            }
            Button("Send a new code") { Task { await model.sendCode() } }
                .disabled(model.isWorking)
                .frame(minHeight: 44)
            Button("Use a different email") { model.useDifferentEmail() }
                .disabled(model.isWorking)
                .frame(minHeight: 44)
        }
    }
}

extension View {
    func emailFieldStyle() -> some View {
        let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
        return padding(12)
            .background(SectionTheme.secondaryGroupedBackground, in: shape)
            .overlay(shape.strokeBorder(.separator))
    }
}
