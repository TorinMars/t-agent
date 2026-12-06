// T-Agent iPhone app: the window scene. It makes the window, passes `t-agent://` links to the root screen (at launch through the
// connection options, later through openURLContexts) and tells it when the app goes to the background and comes back.
import UIKit

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var root: RootViewController?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let rootController = RootViewController(store: EngineStore(defaults: .standard))
        let window = UIWindow(windowScene: windowScene)
        window.backgroundColor = Theme.background
        window.overrideUserInterfaceStyle = .dark
        window.rootViewController = rootController
        window.makeKeyAndVisible()
        self.window = window
        root = rootController
        for context in connectionOptions.urlContexts { rootController.handleIncoming(context.url) }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts { root?.handleIncoming(context.url) }
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        root?.appDidEnterBackground()
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        root?.appWillEnterForeground()
    }
}
