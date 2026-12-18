import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
}

// Signing key: android/keystore.properties, else ~/.reelroom/keystore.properties (kept outside the repo).
val keystoreProps = Properties().apply {
    val local = rootProject.file("keystore.properties")
    val home = File(System.getProperty("user.home"), ".reelroom/keystore.properties")
    val f = if (local.exists()) local else home
    if (f.exists()) f.inputStream().use { load(it) }
}

// Website the app opens, and where it checks for updates. Override with -PreelroomUrl=... -PupdateUrl=...
// Optional fallback address (local testing). Releases leave it empty: the address comes from site.json instead.
val siteUrl = (project.findProperty("reelroomUrl") as String?) ?: ""
// Tiny file in the public releases repo with {"siteUrl": "https://..."}, read when the app starts.
val siteConfigUrl = (project.findProperty("siteConfigUrl") as String?)
    ?: "https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/site.json"
val updateUrl = (project.findProperty("updateUrl") as String?)
    ?: "https://raw.githubusercontent.com/paresh-112/reelroom-releases/main/version.json"

android {
    namespace = "app.reelroom"
    compileSdk = 37

    defaultConfig {
        applicationId = "app.reelroom"
        minSdk = 29 // Android 10: needed to share other apps' sound
        targetSdk = 36
        versionCode = ((project.findProperty("versionCode") as String?) ?: "1").toInt()
        versionName = (project.findProperty("versionName") as String?) ?: "0.1.0"
        buildConfigField("String", "SITE_URL", "\"$siteUrl\"")
        buildConfigField("String", "SITE_CONFIG_URL", "\"$siteConfigUrl\"")
        buildConfigField("String", "UPDATE_URL", "\"$updateUrl\"")
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }

    buildFeatures { buildConfig = true }

    signingConfigs {
        create("release") {
            if (keystoreProps.isNotEmpty()) {
                storeFile = rootProject.file(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = if (keystoreProps.isNotEmpty()) signingConfigs.getByName("release")
            else signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("io.getstream:stream-webrtc-android:1.3.10")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.activity:activity-ktx:1.13.0")
    implementation("androidx.webkit:webkit:1.18.0")
    // Background check for updates (about twice a day) that posts a notification.
    implementation("androidx.work:work-runtime-ktx:2.12.0")

    // JVM unit tests (room crypto against vectors made by the web code). org.json: android.jar's copy is a stub.
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
