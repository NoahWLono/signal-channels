// SPDX-License-Identifier: AGPL-3.0-only
import Foundation

/// This policy is independent of WebKit. ContinuousClock includes time asleep.
@available(iOS 17.0, *)
struct ChannelsLifecycle {
    enum ReturnAction: Equatable {
        case keep
        case lock
        case close
    }

    private(set) var closed = false
    private var hiddenAt: ContinuousClock.Instant?
    private var lockRequired = false

    mutating func conceal(at now: ContinuousClock.Instant = .now) {
        // A scene and the application can both announce the same transition.
        // A later notification must never extend the deadline.
        if hiddenAt == nil { hiddenAt = now }
    }

    mutating func protectedDataUnavailable() {
        lockRequired = true
    }

    mutating func revoke() {
        closed = true
    }

    mutating func returning(authorized: Bool, at now: ContinuousClock.Instant = .now) -> ReturnAction {
        guard authorized, !closed else {
            revoke()
            return .close
        }
        defer {
            hiddenAt = nil
            lockRequired = false
        }
        if lockRequired { return .lock }
        if let hiddenAt, now < hiddenAt || hiddenAt.duration(to: now) >= .seconds(45) {
            return .lock
        }
        return .keep
    }

    // A local random WebKit storage name, independent of the Signal account.
    // Clearing the host defaults or removing this item starts a separate store.
    // This value is never used as an encryption key, origin or network identifier.
    private static let storageKey = "org.privatechannels.webStore.v1"

    @MainActor static func storeID(in preferences: UserDefaults) -> UUID? {
        if let saved = preferences.object(forKey: storageKey) {
            guard let value = saved as? String else { return nil }
            return UUID(uuidString: value)
        }
        let fresh = UUID()
        preferences.set(fresh.uuidString, forKey: storageKey)
        guard preferences.string(forKey: storageKey) == fresh.uuidString else { return nil }
        return fresh
    }

    @MainActor static func forgetStore(in preferences: UserDefaults) -> UUID? {
        let previous = preferences.string(forKey: storageKey)
        preferences.removeObject(forKey: storageKey)
        return previous.flatMap { UUID(uuidString: $0) }
    }
}
