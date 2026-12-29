import Foundation

/// Time off the agenda that isn't an appointment: something in a person's own Google
/// Calendar (when, never what) or hours the business blocked.
struct TakenTime: Identifiable, Hashable {
    enum Kind: Hashable {
        case google
        case block(reason: String?)
    }

    let id: String
    let kind: Kind
    /// Whose time it is; nil is the whole business's.
    let resourceId: String?
    let resourceName: String?
    let startsAt: Date
    let endsAt: Date
}

extension TakenTime {
    init(_ busy: OutsideBusy) {
        let span = "\(busy.startsAt.timeIntervalSince1970)-\(busy.endsAt.timeIntervalSince1970)"
        self.init(id: "google-\(busy.resourceId ?? "")-\(span)", kind: .google,
                  resourceId: busy.resourceId, resourceName: busy.resourceName,
                  startsAt: busy.startsAt, endsAt: busy.endsAt)
    }

    init(_ block: TimeBlock) {
        self.init(id: "block-\(block.id)", kind: .block(reason: TextRules.clean(block.reason)),
                  resourceId: block.resourceId, resourceName: block.resourceName,
                  startsAt: block.startsAt, endsAt: block.endsAt)
    }
}

/// One line of a day in the agenda.
enum AgendaRow: Identifiable, Hashable {
    case appointment(Appointment)
    case taken(TakenTime)

    var id: String {
        switch self {
        case .appointment(let appointment): return appointment.id
        case .taken(let taken): return taken.id
        }
    }

    var startsAt: Date {
        switch self {
        case .appointment(let appointment): return appointment.startsAt
        case .taken(let taken): return taken.startsAt
        }
    }

    var endsAt: Date {
        switch self {
        case .appointment(let appointment): return appointment.endsAt
        case .taken(let taken): return taken.endsAt
        }
    }

    var appointment: Appointment? {
        if case .appointment(let appointment) = self { return appointment }
        return nil
    }
}

enum TakenRules {
    /// What touches a day, cut to it: an event that goes on past midnight shows on both days.
    static func on(_ day: LocalDate, _ taken: [TakenTime], clock: BusinessClock) -> [TakenTime] {
        let (from, to) = clock.range(day, through: day)
        return taken.filter { $0.startsAt < to && $0.endsAt > from }.map {
            TakenTime(id: $0.id, kind: $0.kind, resourceId: $0.resourceId, resourceName: $0.resourceName,
                      startsAt: max($0.startsAt, from), endsAt: min($0.endsAt, to))
        }
    }

    /// The agenda's filters: the chosen people's, or those who work at the chosen location.
    /// What takes the whole business's time always shows.
    static func apply(_ filter: AgendaRules.Filter, to taken: [TakenTime], atLocation: [String]?) -> [TakenTime] {
        taken.filter { item in
            guard let person = item.resourceId else { return true }
            if !filter.professionalIds.isEmpty && !filter.professionalIds.contains(person) { return false }
            if filter.locationId != nil, let atLocation, !atLocation.contains(person) { return false }
            return true
        }
    }

    static func isAllDay(_ taken: TakenTime, day: LocalDate, clock: BusinessClock) -> Bool {
        let (from, to) = clock.range(day, through: day)
        return taken.startsAt <= from && taken.endsAt >= to
    }
}

/// Google's answer, back in the app from the phone's browser.
enum CalendarAnswer: Equatable {
    case granted(code: String, state: String)
    case denied
    case failed

    init(_ url: URL) {
        let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? {
            items.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 }
        }
        if value("error") == "denied" {
            self = .denied
        } else if let code = value("code"), let state = value("state"), value("error") == nil {
            self = .granted(code: code, state: state)
        } else {
            self = .failed
        }
    }
}
