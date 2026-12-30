// SPDX-License-Identifier: AGPL-3.0-only
// Appended only to the XCTest source in a disposable copy of the project.
// The runner replaces both tags with Base64 in that copy.
#if targetEnvironment(simulator)
extension ChannelsHostTests {
    private enum RelayError: Error { case waitForEntry, uiSequence }

    @MainActor func testTimedRelayOnFreshSimulator() async throws {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = try XCTUnwrap(scenes.flatMap { $0.windows }.first { $0.isKeyWindow })
        let scriptData = try XCTUnwrap(Data(base64Encoded: "CHANNEL_TEST_PROGRAM"))
        let script = try XCTUnwrap(String(data: scriptData, encoding: .utf8))
        let fixtureData = try XCTUnwrap(Data(base64Encoded: "CHANNEL_TEST_FIXTURE"))
        var input = try XCTUnwrap(JSONSerialization.jsonObject(with: fixtureData) as? [String: Any])
        input["phrase"] = UUID().uuidString
        for reopen in [false, true] {
            if reopen {
                // Discard the previous controller for longer than the short timer.
                window.rootViewController = UIViewController()
                try await Task.sleep(nanoseconds: 63_000_000_000)
            }
            input["reopen"] = reopen
            let serialized = try JSONSerialization.data(withJSONObject: input)
            let argument = try XCTUnwrap(String(data: serialized, encoding: .utf8))
            let controller = ChannelsViewController()
            window.rootViewController = controller
            controller.loadViewIfNeeded()
            let views = controller.view.subviews.compactMap { $0 as? WKWebView }
            let view = try XCTUnwrap(views.first)
            XCTAssertFalse(view.isInspectable)
            XCTAssertTrue(view.configuration.websiteDataStore.isPersistent)
            try await exerciseRelay(view, script: script, argument: argument)
        }
    }

    @MainActor private func exerciseRelay(_ view: WKWebView, script: String, argument: String) async throws {
        for _ in 0..<600 {
            let ready = try? await view.evaluateJavaScript("!!document.querySelector('main.entry')")
            if ready as? Bool == true {
                let result = try await view.callAsyncJavaScript(
                    script + "\nreturn await exerciseRelay(serialized);",
                    arguments: ["serialized": argument],
                    in: nil,
                    contentWorld: .page
                )
                guard result as? String == "pass" else { throw RelayError.uiSequence }
                return
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw RelayError.waitForEntry
    }
}
#endif
