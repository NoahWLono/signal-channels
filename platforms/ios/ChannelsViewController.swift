// SPDX-License-Identifier: AGPL-3.0-only
import UIKit
import WebKit

/// Locally bundled HTML with no account or database bridge to WebKit.
@available(iOS 17.0, *)
@MainActor
final class ChannelsViewController: UIViewController, WKNavigationDelegate {
    private static let willErase = Notification.Name("org.privatechannels.reset")
    private let origin = URL(string: "https://channels.local.invalid/")!
    private let cover = UIView()
    private var client: WKWebView?
    private var policy = ChannelsLifecycle()
    private var canPresent: @MainActor () -> Bool = { true }

    /// The host can supply an availability check without passing any identifiers.
    func requireRegistration(changesNamed event: Notification.Name,
                             check: @escaping @MainActor () -> Bool) {
        precondition(!isViewLoaded)
        canPresent = check
        NotificationCenter.default.addObserver(
            self, selector: #selector(registrationChanged), name: event, object: nil)
    }

    /// The host also clears its preferences during a full local data reset.
    /// Prefer a fresh random store even if exit interrupts WebKit's disk cleanup.
    static func forgetLocalProfile() {
        NotificationCenter.default.post(name: willErase, object: nil)
        guard let id = ChannelsLifecycle.forgetStore(in: .standard) else { return }
        let store = WKWebsiteDataStore(forIdentifier: id)
        store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast) {}
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Channels"
        view.backgroundColor = .systemBackground
        cover.backgroundColor = .systemBackground
        view.addSubview(cover)
        cover.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            cover.topAnchor.constraint(equalTo: view.topAnchor),
            cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            cover.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            cover.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(revoke), name: Self.willErase, object: nil)
        center.addObserver(self, selector: #selector(hideContents),
                           name: UIApplication.willResignActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(showContents),
                           name: UIApplication.didBecomeActiveNotification, object: nil)
        center.addObserver(self, selector: #selector(protectedDataLocked),
                           name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
        center.addObserver(self, selector: #selector(sceneDeactivated(_:)),
                           name: UIScene.willDeactivateNotification, object: nil)
        center.addObserver(self, selector: #selector(sceneActivated(_:)),
                           name: UIScene.didActivateNotification, object: nil)
        showContents()
    }

    private func installClient() {
        guard let id = ChannelsLifecycle.storeID(in: .standard),
              let file = Bundle.main.url(forResource: "PrivateChannelsClient", withExtension: "html"),
              let document = try? String(contentsOf: file, encoding: .utf8) else {
            showError()
            return
        }
        let config = WKWebViewConfiguration()
        config.websiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let web = WKWebView(frame: .zero, configuration: config)
        client = web
        web.isInspectable = false
        web.allowsLinkPreview = false
        web.navigationDelegate = self
        web.scrollView.contentInsetAdjustmentBehavior = .never
        view.insertSubview(web, belowSubview: cover)
        web.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        // All executable code is local. The reserved origin is never fetched.
        web.loadHTMLString(document, baseURL: origin)
    }

    private func showError() {
        if !cover.subviews.isEmpty { return }
        let label = UILabel()
        label.text = "Channels is unavailable. Close and reopen this screen."
        label.textAlignment = .center
        label.numberOfLines = 0
        label.adjustsFontForContentSizeCategory = true
        label.font = .preferredFont(forTextStyle: .body)
        label.frame = cover.bounds
        label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.addSubview(label)
    }

    private func discardClient() {
        cover.isHidden = false
        client?.isHidden = true
        client?.navigationDelegate = nil
        client?.stopLoading()
        client?.removeFromSuperview()
        client = nil
    }

    @objc private func registrationChanged() {
        if !canPresent() { revoke() }
    }

    @objc private func revoke() {
        policy.revoke()
        guard isViewLoaded else { return }
        discardClient()
        showError()
        if navigationController?.topViewController === self {
            navigationController?.popViewController(animated: false)
        }
    }

    @objc private func protectedDataLocked() {
        policy.protectedDataUnavailable()
        discardClient()
    }

    @objc private func sceneDeactivated(_ note: Notification) {
        guard let scene = note.object as? UIScene, scene === view.window?.windowScene else { return }
        hideContents()
    }

    @objc private func sceneActivated(_ note: Notification) {
        guard let scene = note.object as? UIScene, scene === view.window?.windowScene else { return }
        showContents()
    }

    @objc private func hideContents() {
        policy.conceal()
        client?.isHidden = true
        cover.isHidden = false
    }

    @objc private func showContents() {
        if policy.closed { return }
        if let scene = view.window?.windowScene, scene.activationState != .foregroundActive {
            hideContents()
            return
        }
        guard UIApplication.shared.isProtectedDataAvailable else {
            protectedDataLocked()
            return
        }
        switch policy.returning(authorized: canPresent()) {
        case .close:
            revoke()
            return
        case .lock:
            discardClient()
        case .keep:
            break
        }
        if client == nil { installClient() }
        client?.isHidden = false
        cover.isHidden = client != nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === client else { return }
        discardClient()
        if UIApplication.shared.applicationState == .active { showContents() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let local = url == origin || url?.absoluteString == "about:blank"
        let allowed = webView === client && !policy.closed && action.targetFrame?.isMainFrame == true
            && local && action.navigationType == .other
        decisionHandler(allowed ? .allow : .cancel)
    }
}
