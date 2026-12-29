import AuthenticationServices
import SwiftUI

/// "Google Calendar" in My account: whether the person's own Google account is connected, and
/// connecting it. Google asks in the phone's browser (it takes no sign-ins inside apps), and
/// the answer comes back here, where the app finishes with its own session.
/// Choosing businesses and disconnecting stay on the web.
struct GoogleCalendarSection: View {
    let overview: CalendarOverview
    let onChange: (CalendarOverview) -> Void
    @Environment(Workspace.self) private var workspace
    @Environment(ToastCenter.self) private var toasts
    @Environment(\.webAuthenticationSession) private var webAuthentication
    @State private var connecting = false

    var body: some View {
        Section {
            HStack(spacing: 12) {
                Image("GoogleLogo").resizable().scaledToFit().frame(width: 22, height: 22).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Google Calendar")
                    if let email = overview.connection?.email {
                        Text(email).font(.footnote).foregroundStyle(Theme.muted).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if let connection = overview.connection {
                    Chip(text: connection.isLive ? L.Calendar.connected : L.Calendar.disconnected,
                         tone: connection.isLive ? .success : .warning)
                }
            }
            if overview.canConnect, let title = overview.connectTitle {
                Button {
                    Task { await connect() }
                } label: {
                    HStack {
                        Text(title).fontWeight(.semibold)
                        if connecting { Spacer(); ProgressView() }
                    }
                }
                .disabled(connecting)
            }
        } footer: {
            Text(overview.hint)
        }
    }

    private func connect() async {
        connecting = true
        defer { connecting = false }
        do {
            let consent = try await workspace.api.calendarConsent(scheme: Brand.urlScheme)
            let answer = try await webAuthentication.authenticate(using: consent, callbackURLScheme: Brand.urlScheme)
            switch CalendarAnswer(answer) {
            case .granted(let code, let state):
                onChange(try await workspace.api.finishCalendar(code: code, state: state))
                toasts.show(L.Calendar.done)
                // Their busy hours show in the agenda from now on.
                workspace.changed()
            case .denied:
                toasts.show(L.Calendar.denied, error: true)
            case .failed:
                toasts.show(L.Calendar.failed, error: true)
            }
        } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
            // They closed the browser: nothing to say.
        } catch is CancellationError {
        } catch {
            toasts.error(error)
        }
    }
}

private extension CalendarOverview {
    /// The main calendar is offered now, and they gave less when they connected.
    var canUpgrade: Bool { connection?.isLive == true && access == "primary" && connection?.access != "primary" }

    /// What the button does, or nil when there's nothing to connect.
    var connectTitle: String? {
        guard let connection else { return L.Calendar.connect }
        if !connection.isLive { return L.Calendar.reconnect }
        return canUpgrade ? L.Calendar.upgrade : nil
    }

    var hint: String {
        if !canConnect && connectTitle != nil { return L.Calendar.onTheWeb }
        guard let connection else { return access == "primary" ? L.Calendar.pitchPrimary : L.Calendar.pitch }
        if !connection.isLive { return L.Calendar.reconnectHint }
        return canUpgrade ? L.Calendar.upgradeHint : L.Calendar.manageHint
    }
}
