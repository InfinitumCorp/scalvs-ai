package app.scalvs;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class AdsConfigScriptTest {
    @Test
    public void ads_stay_off_by_default_shape() {
        String js = MainActivity.adsConfigScript(false, false, "ca-app-pub-7308175971826620/3564925547");
        assertEquals(
            "window.SCALVS_ADS_DEBUG=false;window.SCALVS_ADS_ENABLED=false;"
                + "window.SCALVS_ADMOB_BANNER_ID='ca-app-pub-7308175971826620/3564925547';"
                + "window.startScalvsAds&&window.startScalvsAds();",
            js);
    }

    @Test
    public void debug_and_enabled_flags_are_passed_through() {
        String js = MainActivity.adsConfigScript(true, true, "x");
        assertTrue(js.contains("window.SCALVS_ADS_DEBUG=true;"));
        assertTrue(js.contains("window.SCALVS_ADS_ENABLED=true;"));
    }

    @Test
    public void banner_id_cannot_break_out_of_the_string() {
        assertEquals("a\\'b", MainActivity.jsString("a'b"));
        assertEquals("a\\\\b", MainActivity.jsString("a\\b"));
        assertEquals("a\\nb\\rc", MainActivity.jsString("a\nb\rc"));
        assertEquals("\\u2028\\u2029", MainActivity.jsString("  "));
        assertEquals("", MainActivity.jsString(null));
        String js = MainActivity.adsConfigScript(false, false, "x';alert(1);//\n");
        assertFalse(js.contains("x';alert"));
        assertFalse(js.contains("\n"));
    }
}
