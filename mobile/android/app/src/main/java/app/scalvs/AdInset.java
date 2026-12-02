package app.scalvs;

import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.webkit.WebView;

/**
 * Keeps the AdMob banner from covering the page. @capacitor-community/admob draws the
 * banner over the bottom of the WebView (same parent, no resize), which would hide the
 * composer that scalvs.app keeps stuck to the bottom of the screen. This watches the
 * layout and gives the WebView a bottom margin equal to the visible banner, so the page
 * ends where the banner starts. With no banner (ads off, consent refused, banner hidden
 * or removed) the margin is 0 and the layout is exactly as before.
 *
 * The Google Mobile Ads SDK is the plugin's private dependency, so the banner is found by
 * class name (com.google.android.gms.ads.BaseAdView and its subclasses) rather than type.
 */
final class AdInset implements ViewTreeObserver.OnGlobalLayoutListener {
    private final WebView web;
    private final int[] loc = new int[2];

    private AdInset(WebView web) {
        this.web = web;
    }

    static void attach(WebView web) {
        if (web == null) return;
        web.getViewTreeObserver().addOnGlobalLayoutListener(new AdInset(web));
    }

    @Override
    public void onGlobalLayout() {
        if (!(web.getParent() instanceof ViewGroup)) return;
        ViewGroup parent = (ViewGroup) web.getParent();
        if (!(web.getLayoutParams() instanceof ViewGroup.MarginLayoutParams)) return;
        ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) web.getLayoutParams();
        int inset = bannerInset(parent);
        if (lp.bottomMargin != inset) {
            lp.bottomMargin = inset;
            web.setLayoutParams(lp);
        }
    }

    /** Height from the top of the visible banner to the bottom of the parent, or 0. */
    private int bannerInset(ViewGroup parent) {
        View ad = findAd(parent);
        if (ad == null || !ad.isShown() || ad.getHeight() == 0) return 0;
        ad.getLocationOnScreen(loc);
        int adTop = loc[1];
        parent.getLocationOnScreen(loc);
        int parentBottom = loc[1] + parent.getHeight();
        // Only a banner in the lower half of the screen (ads.js uses BOTTOM_CENTER).
        if (adTop < loc[1] + parent.getHeight() / 2) return 0;
        return Math.max(0, parentBottom - adTop);
    }

    private static View findAd(ViewGroup group) {
        for (int i = 0; i < group.getChildCount(); i++) {
            View child = group.getChildAt(i);
            if (isAdView(child)) return child;
            if (child instanceof ViewGroup && !(child instanceof WebView)) {
                View found = findAd((ViewGroup) child);
                if (found != null) return found;
            }
        }
        return null;
    }

    static boolean isAdView(Object view) {
        for (Class<?> c = view.getClass(); c != null; c = c.getSuperclass()) {
            if ("com.google.android.gms.ads.BaseAdView".equals(c.getName())) return true;
        }
        return false;
    }
}
