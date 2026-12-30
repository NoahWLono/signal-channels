// SPDX-License-Identifier: AGPL-3.0-only
import UIKit

@main
final class ChannelsApplication: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: "Channels", sessionRole: session.role)
        configuration.delegateClass = ChannelsScene.self
        return configuration
    }
}
final class ChannelsScene: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = ChannelsViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}
