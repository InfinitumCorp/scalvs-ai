import AmplitudeSwift
import Foundation

/// Privacy-first Amplitude iOS SDK. Public API key only (not the Secret key).
/// Sessions and screen views only (no app lifecycle events). No element interactions,
/// no session replay, no IP tracking. Does not change any existing UI.
/// Amplitude-Swift 1.20.0 has no latitude/longitude or advertising-ID (IDFA) tracking at all
/// (TrackingOptions has no such field), so city, DMA, region, IP and IDFV are the ones to turn off.
enum AmplitudeBoot {
    static let apiKey = "756c0bc80c5cb27386bfd7b2b13196c8"
    private static var started = false

    static func start() {
        if started { return }
        started = true
        let tracking = TrackingOptions()
            .disableTrackIpAddress()
            .disableTrackCity()
            .disableTrackDMA()
            .disableTrackRegion()
            .disableTrackIDFV()
        let config = Configuration(
            apiKey: apiKey,
            serverZone: .US,
            trackingOptions: tracking,
            autocapture: [.sessions, .screenViews], // page views and sessions only (Infinitum rule)
            enableAutoCaptureRemoteConfig: false,
            enableDiagnostics: false
        )
        _ = Amplitude(configuration: config)
    }
}
