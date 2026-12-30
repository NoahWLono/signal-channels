// SPDX-License-Identifier: AGPL-3.0-only
// This file belongs only to the standalone XCTest bundle.
import UIKit
import WebKit
import XCTest
@testable import Channels

final class ChannelsHostTests: XCTestCase {
    @MainActor private func host() async throws -> (ChannelsViewController, WKWebView) {
        let controller = ChannelsViewController()
        controller.loadViewIfNeeded()
        let web = try XCTUnwrap(controller.view.subviews.compactMap { $0 as? WKWebView }.first)
        for _ in 0..<300 {
            if !web.isLoading {
                let ready = try? await web.evaluateJavaScript("!!document.querySelector('main.entry')")
                if ready as? Bool == true { return (controller, web) }
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw HostError.missingLocalEntry
    }

    @MainActor func testLocalDocumentAndAppSwitcherCover() async throws {
        let (controller, web) = try await host()
        XCTAssertFalse(web.isInspectable)
        XCTAssertFalse(web.allowsLinkPreview)
        XCTAssertTrue(web.configuration.websiteDataStore.isPersistent)
        XCTAssertFalse(web.configuration.preferences.javaScriptCanOpenWindowsAutomatically)
        let value = try await web.evaluateJavaScript("""
            window.isSecureContext && self.origin === 'https://channels.local.invalid'
            && !!crypto.subtle && !!indexedDB && !!WebAssembly
            && !!document.querySelector("input[type='password']")
            && !document.querySelector('script[src],iframe,object')
            """)
        XCTAssertEqual(value as? Bool, true)
        let cover = try XCTUnwrap(controller.view.subviews.last)
        XCTAssertFalse(cover === web)
        NotificationCenter.default.post(name: UIApplication.willResignActiveNotification, object: nil)
        XCTAssertFalse(cover.isHidden)
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        XCTAssertTrue(cover.isHidden)
    }

    @MainActor func testIndexedDBAcrossControllers() async throws {
        // Touch only a UUID-named test store. No service is contacted.
        let store = "test-" + UUID().uuidString
        let (first, writer) = try await host()
        try await exercise(writer, name: store, writing: true)
        let (second, reader) = try await host()
        try await exercise(reader, name: store, writing: false)
        withExtendedLifetime((first, second)) {}
    }

    @MainActor func testLossOfProtectedDataReplacesTheView() async throws {
        let (controller, original) = try await host()
        NotificationCenter.default.post(
            name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
        XCTAssertNil(original.superview)
        XCTAssertNil(original.navigationDelegate)
        XCTAssertTrue(controller.view.subviews.compactMap { $0 as? WKWebView }.isEmpty)
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        let fresh = try XCTUnwrap(controller.view.subviews.compactMap { $0 as? WKWebView }.first)
        XCTAssertFalse(fresh === original)
        XCTAssertFalse(fresh.isInspectable)
    }

    @MainActor func testRegistrationLossPreventsReentry() {
        let name = Notification.Name("test-" + UUID().uuidString)
        let controller = ChannelsViewController()
        let authorization = TestAuthorization()
        controller.requireRegistration(changesNamed: name) { authorization.registered }
        controller.loadViewIfNeeded()
        XCTAssertEqual(controller.view.subviews.compactMap { $0 as? WKWebView }.count, 1)
        authorization.registered = false
        NotificationCenter.default.post(name: name, object: nil)
        XCTAssertTrue(controller.view.subviews.compactMap { $0 as? WKWebView }.isEmpty)
        authorization.registered = true
        NotificationCenter.default.post(name: UIApplication.didBecomeActiveNotification, object: nil)
        XCTAssertTrue(controller.view.subviews.compactMap { $0 as? WKWebView }.isEmpty)

        let unregistered = ChannelsViewController()
        unregistered.requireRegistration(changesNamed: name) { false }
        unregistered.loadViewIfNeeded()
        XCTAssertTrue(unregistered.view.subviews.compactMap { $0 as? WKWebView }.isEmpty)
    }

    @MainActor private final class TestAuthorization {
        var registered = true
    }

    @MainActor private func exercise(_ web: WKWebView, name: String, writing: Bool) async throws {
        let script = """
        (() => {
          window.fixtureResult = "waiting";
          const name = "\(name)";
          const write = \(writing ? "true" : "false");
          const open = indexedDB.open(name, 1);
          open.onupgradeneeded = () => open.result.createObjectStore("marker");
          open.onerror = () => { window.fixtureResult = "open failed"; };
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("marker", write ? "readwrite" : "readonly");
            const store = tx.objectStore("marker");
            const value = write ? store.put("channels", 1) : store.get(1);
            tx.onabort = () => { db.close(); window.fixtureResult = "aborted"; };
            tx.oncomplete = () => {
              const valid = write ? value.result === 1 : value.result === "channels";
              db.close();
              if (!write) indexedDB.deleteDatabase(name);
              window.fixtureResult = valid ? "ok" : "mismatch";
            };
          };
          return true;
        })()
        """
        _ = try await web.evaluateJavaScript(script)
        for _ in 0..<100 {
            let result = try await web.evaluateJavaScript("window.fixtureResult") as? String
            if result != "waiting" {
                XCTAssertEqual(result, "ok")
                return
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTFail("The synthetic IndexedDB transaction timed out.")
    }

    // A disposable store keeps this test separate from any application vault.
    // These are public test settings only. The .invalid service is never called.
    private let testConnection = #"{"relay":"https://offline.invalid/ohttp","pin":"AEoBABAEQ3yKq0JYwsYwZuqe1uSrq8qFxw0KPcHBNaZHPfc9AmWnpiDKaLdS3rD1OA_Jigh-k8C6BLpkCXVqU5O0nn1C1gAEAAEAAg","issuer":"3EgX-wksETnLFZAWdstbwesFv2Sdy8sAj69hoUgc6n0Kxm0LAfC8JPmB7z3RBj6d1HKBaoVYnsijFCAG6opoRhjE9UGpj9_4Qu_YoTwkwrCAT7KcdVgn6RKCJCb_nmoRIlmg4KZhgURoHu-jfvmo5RdAokYrc3ccaVoPo4CztHJOY4geG7P2W_OK6nCETWexTGkIyY7aDHASgwzTIVioFFxDsVI_yRU45O7Inh3s2hAQUFs_z5ZwZYGrQffx87V3mKqISIa4zXLu912tp7OPiJLbJvrxLvL00tcKySBCBRM"}"#

    // This same UI sequence is exercised by test/ios_profile.py in WebKit.
    private let profileFlow = """
        const waitFor = async predicate => {
            for (let i = 0; i < 600; i++) {
                if (predicate()) return;
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            throw new Error("Screen transition timed out");
        };
        const field = selector => document.querySelector(selector);
        const passwords = () => document.querySelectorAll('form input[type="password"]');
        const locked = () => field('main.entry') && passwords().length === 1;
        const unlocked = () => field('main.workspace button[aria-label="Lock"]');
        const input = (control, value) => {
            control.value = value;
            control.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const submit = async () => {
            await Promise.resolve();
            field('form button.primary').click();
        };
        await waitFor(() => passwords().length === 2);
        if (field('form textarea')) input(field('form textarea'), settings);
        for (const control of passwords()) input(control, phrase);
        await submit();
        await waitFor(unlocked);
        unlocked().click();
        await waitFor(locked);
        input(passwords()[0], phrase + 'wrong');
        await submit();
        await waitFor(() => field('form [role="alert"]'));
        if (unlocked() || !locked()) return false;
        input(passwords()[0], phrase);
        await submit();
        await waitFor(unlocked);
        unlocked().click();
        await waitFor(locked);
        return !field('main.workspace') && passwords()[0].value === '';
        """

    @MainActor func testCreateProfileRejectWrongPassphraseAndRelock() async throws {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let client = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 844),
                               configuration: config)
        let file = try XCTUnwrap(Bundle.main.url(forResource: "PrivateChannelsClient", withExtension: "html"))
        let html = try String(contentsOf: file, encoding: .utf8)
        let origin = try XCTUnwrap(URL(string: "https://channels.local.invalid/"))
        client.loadHTMLString(html, baseURL: origin)
        for _ in 0..<600 {
            let ready = try? await client.evaluateJavaScript("!!document.querySelector('main.entry')")
            if ready as? Bool == true {
                let result = try await client.callAsyncJavaScript(
                    profileFlow,
                    arguments: ["settings": testConnection, "phrase": UUID().uuidString],
                    in: nil,
                    contentWorld: .page
                )
                XCTAssertEqual(result as? Bool, true)
                return
            }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw HostError.missingLocalEntry
    }


    private enum HostError: Error { case missingLocalEntry }
}
