import UIKit
import WebKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = ScalvsBridgeViewController()
        window?.makeKeyAndVisible()

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}

/// The Capacitor bridge with two AdMob hooks:
/// - the ad flags are set at document start, so `boot()` in www/index.html sees them before it
///   decides whether to start the banner (a delayed evaluateJavaScript could land after it);
/// - the banner, which @capacitor-community/admob lays over the bottom of the web view, gets
///   matching bottom insets, so it never covers the composer scalvs.app keeps at the bottom.
///   With no banner the insets are 0 and the layout is exactly as before.
class ScalvsBridgeViewController: CAPBridgeViewController {
    private var adInset: CGFloat = 0
    /// hideBanner/resumeBanner only flip isHidden, which starts no layout pass: watch it.
    private var bannerHidden: NSKeyValueObservation?
    private weak var watchedBanner: UIView?

    /// AdMob banner on. Set `adsEnabled` to false to turn it off.
    /// Debug builds serve Google's TEST banner unit; release builds the SCALVS.ai unit
    /// (same ids as mobile/www/ads-config.js).
    static let adsEnabled = true
    #if DEBUG
    static let adsDebug = true
    static let bannerId = "ca-app-pub-3940256099942544/2934735716" // TEST unit (Google sample)
    #else
    static let adsDebug = false
    static let bannerId = "ca-app-pub-7308175971826620/4686610539"
    #endif

    static var adsConfigJs: String {
        "window.SCALVS_ADS_DEBUG=\(adsDebug);window.SCALVS_ADS_ENABLED=\(adsEnabled);window.SCALVS_ADMOB_BANNER_ID='\(bannerId)';"
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        let script = WKUserScript(source: Self.adsConfigJs, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        webView?.configuration.userContentController.addUserScript(script)
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        guard let webView = webView else { return }
        var inset: CGFloat = 0
        let found = webView.subviews.first(where: Self.isBanner)
        if let found = found, found !== watchedBanner {
            watchedBanner = found
            bannerHidden = found.observe(\.isHidden, options: [.new]) { [weak self] _, _ in
                DispatchQueue.main.async { self?.view.setNeedsLayout() }
            }
        }
        if let banner = found,
           !banner.isHidden, banner.alpha > 0, banner.frame.height > 0,
           banner.frame.minY > webView.bounds.midY {
            inset = max(0, webView.bounds.maxY - banner.frame.minY)
        }
        guard inset != adInset else { return }
        adInset = inset
        webView.scrollView.contentInset.bottom = inset
        webView.scrollView.verticalScrollIndicatorInsets.bottom = inset
        if #available(iOS 15.5, *) {
            // Shrinks the layout viewport, so position: fixed / sticky bottom content sits above it.
            let insets = UIEdgeInsets(top: 0, left: 0, bottom: inset, right: 0)
            webView.setMinimumViewportInset(insets, maximumViewportInset: insets)
        }
    }

    /// Google Mobile Ads banner view (GADBannerView, BannerView in SDK 12+), matched by class name
    /// because the SDK is the plugin's dependency, not the app's.
    private static func isBanner(_ view: UIView) -> Bool {
        var cls: AnyClass? = type(of: view)
        while let c = cls {
            let name = NSStringFromClass(c)
            if name == "GADBannerView" || name.hasSuffix(".BannerView") || name == "BannerView" { return true }
            cls = class_getSuperclass(c)
        }
        return false
    }
}
