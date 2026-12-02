// AdMob identifiers for SCALVS.ai. The banner is on; the native apps set the
// final word before this shell runs (Android BuildConfig.ADS_ENABLED and
// ADMOB_BANNER_ID, iOS SceneDelegate.swift), so `enabled` here is only the
// fallback. Debug builds use the Google TEST banner units (ca-app-pub-3940256099942544,
// never real impressions); release builds use the SCALVS.ai units below.
window.SCALVS_ADS = {
  enabled: true,
  androidAppId: 'ca-app-pub-7308175971826620~7610167678',
  iosAppId: 'ca-app-pub-7308175971826620~6079583254',
  testBannerAndroid: 'ca-app-pub-3940256099942544/6300978111',
  testBannerIos: 'ca-app-pub-3940256099942544/2934735716',
  releaseBannerAndroid: 'ca-app-pub-7308175971826620/3564925547',
  releaseBannerIos: 'ca-app-pub-7308175971826620/4686610539'
};
