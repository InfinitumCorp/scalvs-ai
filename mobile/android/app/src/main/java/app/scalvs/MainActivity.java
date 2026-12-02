package app.scalvs;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.BridgeActivity;
import java.util.Collections;

public class MainActivity extends BridgeActivity {
    private boolean documentStartConfig = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // "Sign in with Cumulus ID" and "Create a Cumulus ID" run on id.cumuluscloud.app inside the
        // app (allowNavigation) and come back to SCALVS signed in. Passkeys need WebAuthn in the
        // WebView; it also needs id.cumuluscloud.app/.well-known/assetlinks.json to list app.scalvs.
        WebView web = getBridge() != null ? getBridge().getWebView() : null;
        if (web != null && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_AUTHENTICATION)) {
            WebSettingsCompat.setWebAuthenticationSupport(web.getSettings(), WebSettingsCompat.WEB_AUTHENTICATION_SUPPORT_FOR_APP);
        }
        Analytics.start(this);
        if (web != null) {
            AdInset.attach(web);
            if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                // Set before the shell's own scripts run, so boot() in www/index.html sees the
                // native flags (an evaluateJavascript call lands before or after the page).
                // Only the app's own shell (https://localhost) gets it.
                WebViewCompat.addDocumentStartJavaScript(web, adsConfigJs(),
                    Collections.singleton("https://localhost"));
                documentStartConfig = true;
            }
        }
        injectAdsConfig();
    }

    @Override
    public void onStart() {
        super.onStart();
        injectAdsConfig();
    }

    /**
     * Pushes Gradle BuildConfig (ADS_ENABLED, debug vs release banner id) into
     * the WebView so ads.js can use test units in debug and the real unit in
     * release. Only used on WebViews without document-start scripts; there the
     * shell may already have booted, so this also starts the banner.
     */
    private void injectAdsConfig() {
        if (documentStartConfig || getBridge() == null) return;
        WebView web = getBridge().getWebView();
        if (web == null) return;
        web.evaluateJavascript(adsConfigJs() + "window.startScalvsAds&&window.startScalvsAds();", null);
    }

    /** window.SCALVS_ADS_DEBUG / _ENABLED / _ADMOB_BANNER_ID from Gradle BuildConfig. */
    static String adsConfigJs() {
        String banner = BuildConfig.ADMOB_BANNER_ID.replace("\\", "\\\\").replace("'", "\\'");
        return "window.SCALVS_ADS_DEBUG=" + (BuildConfig.DEBUG ? "true" : "false")
            + ";window.SCALVS_ADS_ENABLED=" + (BuildConfig.ADS_ENABLED ? "true" : "false")
            + ";window.SCALVS_ADMOB_BANNER_ID='" + banner + "';";
    }
}
