import SwiftUI

/// Busy or blocked time between the appointments: flat and quiet, so the cards stand out.
struct TakenRow: View {
    let taken: TakenTime
    let day: LocalDate
    @Environment(Workspace.self) private var workspace
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .subheadline) private var timeWidth: CGFloat = 50
    @ScaledMetric(relativeTo: .subheadline) private var logo: CGFloat = 16

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                    Text(hours).font(.subheadline.weight(.semibold)).monospacedDigit()
                    title
                    who
                }
            } else {
                HStack(alignment: .center, spacing: 12) {
                    if allDay {
                        Text(L.Agenda.allDay).font(.caption.weight(.semibold))
                            .frame(width: timeWidth, alignment: .leading)
                    } else {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(workspace.clock.time(of: taken.startsAt)).font(.subheadline.weight(.semibold))
                            Text(workspace.clock.time(of: taken.endsAt)).font(.caption).foregroundStyle(Theme.subtle)
                        }
                        .fontDesign(.rounded)
                        .monospacedDigit()
                        .frame(width: timeWidth, alignment: .leading)
                    }
                    RoundedRectangle(cornerRadius: 2, style: .continuous)
                        .fill(Theme.subtle.opacity(0.4))
                        .frame(width: 4)
                        .frame(maxHeight: .infinity)
                    VStack(alignment: .leading, spacing: 3) {
                        title
                        who
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .foregroundStyle(Theme.muted)
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.fill, in: RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([hours, name, isGoogle ? "Google Calendar" : nil, person].compactMap { $0 }.joined(separator: ", "))
    }

    private var isGoogle: Bool { taken.kind == .google }
    private var allDay: Bool { TakenRules.isAllDay(taken, day: day, clock: workspace.clock) }
    private var hours: String {
        allDay ? L.Agenda.allDay : "\(workspace.clock.time(of: taken.startsAt)) – \(workspace.clock.time(of: taken.endsAt))"
    }

    private var name: String {
        switch taken.kind {
        case .google: return L.Agenda.busy
        case .block(let reason): return reason ?? L.Agenda.blocked
        }
    }

    /// Whose time it is. Professionals only get their own, so it goes without saying.
    private var person: String? {
        if let name = taken.resourceName { return workspace.isAdmin ? name : nil }
        return isGoogle ? nil : L.Agenda.wholeBusiness
    }

    private var title: some View {
        HStack(spacing: 7) {
            if isGoogle {
                Image("GoogleLogo").resizable().scaledToFit().frame(width: logo, height: logo)
            } else {
                Image(systemName: "lock.fill").font(.footnote)
            }
            Text(name).font(.subheadline.weight(.semibold)).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
        }
    }

    @ViewBuilder
    private var who: some View {
        if let person {
            HStack(spacing: 5) {
                if taken.resourceId != nil {
                    Circle().fill(workspace.color(for: taken.resourceId)).frame(width: 7, height: 7)
                }
                Text(person).font(.footnote).lineLimit(1)
            }
        }
    }
}
