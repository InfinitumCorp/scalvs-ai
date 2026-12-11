package app.scalvs;

import android.os.Bundle;
import android.webkit.WebView;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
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
        // The shell page (www/index.html) calls startScalvsAds() as soon as it loads and then moves on
        // to scalvs.app, so a script evaluated after onCreate ran on the empty document or too late and
        // the Gradle values never arrived. A document-start script sets them before any page script,
        // on the bundled shell's origin only.
        if (web != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web,
                adsConfigScript(BuildConfig.DEBUG, BuildConfig.ADS_ENABLED, BuildConfig.ADMOB_BANNER_ID),
                Collections.singleton(SHELL_ORIGIN));
        }
        injectAdsConfig();
    }

    /** Where Capacitor serves the bundled www/ shell (default https scheme, host "localhost"). */
    static final String SHELL_ORIGIN = "https://localhost";

    @Override
    public void onStart() {
        super.onStart();
        injectAdsConfig();
    }

    /**
     * Pushes Gradle BuildConfig (ADS_ENABLED, debug vs release banner id) into
     * the WebView so ads.js can use test units in debug and the real unit in
     * release. Ads stay off until ADS_ENABLED is flipped to true.
     */
    private void injectAdsConfig() {
        if (getBridge() == null) return;
        WebView web = getBridge().getWebView();
        if (web == null) return;
        web.evaluateJavascript(adsConfigScript(BuildConfig.DEBUG, BuildConfig.ADS_ENABLED, BuildConfig.ADMOB_BANNER_ID), null);
    }

    /** The script injectAdsConfig runs; pure so it can be unit tested. */
    static String adsConfigScript(boolean debug, boolean adsEnabled, String bannerId) {
        return "window.SCALVS_ADS_DEBUG=" + (debug ? "true" : "false")
            + ";window.SCALVS_ADS_ENABLED=" + (adsEnabled ? "true" : "false")
            + ";window.SCALVS_ADMOB_BANNER_ID='" + jsString(bannerId) + "';"
            + "window.startScalvsAds&&window.startScalvsAds();";
    }

    /** Escapes a value for a single-quoted JavaScript string literal. */
    static String jsString(String value) {
        if (value == null) return "";
        StringBuilder out = new StringBuilder(value.length() + 8);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '\\': out.append("\\\\"); break;
                case '\'': out.append("\\'"); break;
                case '\n': out.append("\\n"); break;
                case '\r': out.append("\\r"); break;
                case ' ': out.append("\\u2028"); break;
                case ' ': out.append("\\u2029"); break;
                default: out.append(c);
            }
        }
        return out.toString();
    }
}
