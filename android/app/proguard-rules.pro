# WebRTC uses JNI: keep everything it calls by name.
-keep class org.webrtc.** { *; }
-dontwarn org.webrtc.**
# Methods the web page calls through the JavaScript bridge.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
