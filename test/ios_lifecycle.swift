// SPDX-License-Identifier: AGPL-3.0-only
// Compile with the same policy source as the iOS app. No Apple frameworks.
import Foundation

@available(iOS 17.0, *)
@main
struct ValidateLifecycle {
    @MainActor static func main() throws {
        let origin = ContinuousClock.now
        var gate = ChannelsLifecycle()
        precondition(gate.returning(authorized: true, at: origin) == .keep)
        let intervals = [0, 1, 30_000, 44_999, 45_000, 45_001, 300_000, 86_400_000]
        for milliseconds in intervals {
            gate.conceal(at: origin)
            let decision = gate.returning(authorized: true, at: origin.advanced(by: .milliseconds(milliseconds)))
            precondition(decision == (milliseconds < 45_000 ? .keep : .lock))
        }
        gate.conceal(at: origin)
        gate.conceal(at: origin.advanced(by: .seconds(44)))
        precondition(gate.returning(authorized: true, at: origin.advanced(by: .seconds(45))) == .lock)
        precondition(gate.returning(authorized: true) == .keep)
        gate.conceal(at: origin)
        precondition(gate.returning(authorized: true, at: origin.advanced(by: .seconds(-1))) == .lock)
        gate.protectedDataUnavailable()
        precondition(gate.returning(authorized: true) == .lock)
        precondition(gate.returning(authorized: false) == .close)
        precondition(gate.closed)
        precondition(gate.returning(authorized: true) == .close)
        var removed = ChannelsLifecycle()
        removed.revoke()
        precondition(removed.returning(authorized: true) == .close)

        // Only write to fresh UUID-named test suites. Never use an app domain.
        let domain = "ChannelsTest-" + UUID().uuidString
        let otherDomain = "ChannelsTest-" + UUID().uuidString
        let a = UserDefaults(suiteName: domain)!
        let b = UserDefaults(suiteName: otherDomain)!
        defer {
            a.removePersistentDomain(forName: domain)
            b.removePersistentDomain(forName: otherDomain)
        }
        precondition(ChannelsLifecycle.forgetStore(in: a) == nil)
        let first = ChannelsLifecycle.storeID(in: a)!
        let second = ChannelsLifecycle.storeID(in: b)!
        precondition(first != second)
        precondition(ChannelsLifecycle.storeID(in: UserDefaults(suiteName: domain)!) == first)
        precondition(ChannelsLifecycle.forgetStore(in: a) == first)
        precondition(ChannelsLifecycle.storeID(in: a)! != first)
        precondition(ChannelsLifecycle.storeID(in: b) == second)
        let key = "org.privatechannels.webStore.v1"
        for invalid in ["", "not a UUID", 42] as [Any] {
            a.set(invalid, forKey: key)
            precondition(ChannelsLifecycle.storeID(in: a) == nil)
        }
        b.removePersistentDomain(forName: otherDomain)
        precondition(ChannelsLifecycle.storeID(in: b)! != second)
        let result: [String: Any] = [
            "elapsedMilliseconds": intervals,
            "relockMilliseconds": 45_000,
            "duplicateHidePreservesDeadline": true,
            "clockRegressionLocks": true,
            "protectedDataLossLocks": true,
            "registrationLossCloses": true,
            "sameControllerCannotReopen": true,
            "storesTested": 2,
            "newScopeAfterReset": true,
            "malformedValuesRejected": 3,
            "scope": "Swift Foundation only. Monotonic instants supplied to the policy and two temporary preference suites. No Apple UI, WKWebView or physical erasure is tested."
        ]
        let data = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
        print(String(decoding: data, as: UTF8.self))
    }
}
