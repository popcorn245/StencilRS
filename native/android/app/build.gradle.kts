plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.stencilrs.spike"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.stencilrs.spike"
        minSdk = 28
        targetSdk = 36
        versionCode = 1
        versionName = "0.0.1"
    }

    buildTypes {
        // Benchmarks run the release build (debuggable apps are slower), signed with the debug key.
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // libstencilrs_native.so is built by native/scripts/build-android.(sh|ps1) into src/main/jniLibs.
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
}
