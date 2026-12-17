/**
 * On/off switches for whole features. Turning one off only hides it from the website; its code stays in place.
 */

/**
 * The Android app (APK) for sharing a phone's screen. Hidden for now: the website is web-only, so the home page
 * doesn't link to it and /download sends people to the home page. Set to true to bring both back.
 * Installed apps are unaffected: they look for updates in the reelroom-releases repo, not on this website.
 */
export const ANDROID_APP_ON = false;
