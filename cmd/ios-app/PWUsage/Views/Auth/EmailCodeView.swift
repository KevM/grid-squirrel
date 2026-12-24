import SwiftUI

/// The email field, then the code field, shared by sign-in and confirm-email.
struct EmailCodeView: View {
    @ObservedObject var model: EmailCodeModel
    let emailButtonTitle: String

    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 12) {
            switch model.step {
            case .enterEmail:
                feedback
                emailStep
            case .enterCode, .done: codeStep
            }
        }
        .onChange(of: model.message) { _, text in
            if let text { AccessibilityNotification.Announcement(text).post() }
        }
    }

    private var isPad: Bool {
        UIDevice.current.userInterfaceIdiom == .pad
    }

    @ViewBuilder private var feedback: some View {
        if let message = model.message {
            Text(message)
                .font(.footnote)
                .foregroundStyle(.red)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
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
                Text(emailButtonTitle)
            }
            .buttonStyle(SignInButtonStyle())
            .disabled(model.isWorking || model.email.isEmpty)
        }
    }

    private var instructions: some View {
        Text("Enter the 6-digit code we emailed you.")
            .font(.subheadline)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var codeStep: some View {
        VStack(spacing: 12) {
            if !isPad {
                feedback
                instructions
            }
            TextField("Code", text: $model.code)
                .textContentType(.oneTimeCode)
                .keyboardType(.numberPad)
                .multilineTextAlignment(isPad ? .center : .leading)
                .focused($focused)
                .padding(.horizontal, isPad ? 36 : 0)
                .emailFieldStyle()
                .overlay(alignment: .trailing) {
                    // A movable keypad can still cover actions below the field.
                    if isPad, focused {
                        Button { focused = false } label: {
                            Image(systemName: "keyboard.chevron.compact.down")
                                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                                .frame(width: 44, height: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Hide keyboard")
                    }
                }
                .onChange(of: model.code) { Task { await model.codeChanged() } }
                .onAppear { focused = true }
            if isPad {
                instructions
                feedback
            }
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
