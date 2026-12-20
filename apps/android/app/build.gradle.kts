import java.util.Properties

plugins {
    id("com.android.application")
    kotlin("plugin.compose")
    kotlin("plugin.serialization")
    id("com.google.devtools.ksp")
}

val signing = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.isFile }?.inputStream()?.use(::load)
}
abstract class StageEvalAssets : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val reports: DirectoryProperty

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val pricing: RegularFileProperty

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val actionCases: RegularFileProperty

    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val actionReports: DirectoryProperty

    @get:OutputDirectory
    abstract val assets: DirectoryProperty

    @get:javax.inject.Inject
    abstract val files: FileSystemOperations

    @TaskAction
    fun stage() {
        files.sync {
            from(reports) {
                include("*-galaxy-initial.json", "*-galaxy-diagnostic.json", "*-galaxy-groq.json", "*-galaxy-*-aggregate.json")
                into("dictation-evals")
            }
            from(pricing) { into("dictation-evals") }
            from(actionCases) { into("instant-actions-evals") }
            from(actionReports) {
                include("*-local.json")
                into("instant-actions-evals/runs")
            }
            into(assets)
        }
    }
}
val stageEvalAssets by tasks.registering(StageEvalAssets::class) {
    reports.set(rootProject.layout.projectDirectory.dir("tools/dictation-eval/results"))
    pricing.set(rootProject.layout.projectDirectory.file("tools/dictation-eval/pricing.json"))
    actionCases.set(rootProject.layout.projectDirectory.file("tools/instant-actions-eval/cases.json"))
    actionReports.set(rootProject.layout.projectDirectory.dir("tools/instant-actions-eval/results"))
    assets.set(layout.buildDirectory.dir("generated/evalAssets"))
}

abstract class GenerateHomeWifiResources : DefaultTask() {
    @get:Input abstract val host: Property<String>
    @get:OutputDirectory abstract val resources: DirectoryProperty

    @TaskAction
    fun generate() {
        val name = host.get()
        require(name.isEmpty() || Regex("(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.){2,}ts\\.net").matches(name)) {
            "homeWifiHandoffHost must be one complete Tailscale MagicDNS name"
        }
        val root = resources.get().asFile
        val exception = if (name.isEmpty()) "" else """
          <domain-config cleartextTrafficPermitted="true">
            <domain includeSubdomains="false">$name</domain>
          </domain-config>
        """
        root.resolve("xml/home_wifi_network_security.xml").apply {
            parentFile.mkdirs()
            writeText("""
                <network-security-config>
                  <base-config cleartextTrafficPermitted="false"/>
                  $exception
                </network-security-config>
            """.trimIndent())
        }
        root.resolve("values/home_wifi_build.xml").apply {
            parentFile.mkdirs()
            writeText("""<resources><string name="mods_home_wifi_host" translatable="false">$name</string></resources>""")
        }
    }
}

val generateHomeWifiResources by tasks.registering(GenerateHomeWifiResources::class) {
    host.set(providers.gradleProperty("homeWifiHandoffHost").orElse(""))
    resources.set(layout.buildDirectory.dir("generated/homeWifiResources"))
}
androidComponents.onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(stageEvalAssets, StageEvalAssets::assets)
    variant.sources.res?.addGeneratedSourceDirectory(generateHomeWifiResources, GenerateHomeWifiResources::resources)
}
android {
    namespace = "dev.patrickgold.florisboard"
    packaging.resources.excludes += setOf("META-INF/*.SF", "META-INF/*.RSA", "META-INF/*.DSA", "META-INF/versions/**", "OSGI-INF/**")
    compileSdk = 36
    defaultConfig {
        applicationId = "com.doview.dictation"
        minSdk = 26
        targetSdk = 36
        versionCode = 219
        versionName = "0.8.14"
        ndk.abiFilters += providers.gradleProperty("modsAbi").orNull?.let(::listOf)
            ?: listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    buildFeatures { compose = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    if (signing.containsKey("storeFile")) {
        signingConfigs.create("localRelease") {
            storeFile = rootProject.file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }
    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            if (providers.gradleProperty("modsLeanDebug").orNull == "true") {
                // Keep the legacy upgrade identity while disabling debugger and run-as access.
                isDebuggable = false
                signingConfig = signingConfigs.getByName("debug")
                isMinifyEnabled = true
                isShrinkResources = true
                proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            }
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfigs.findByName("localRelease")?.let { signingConfig = it }
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        create("benchmark") {
            initWith(getByName("release"))
            applicationIdSuffix = ".bench"
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += "release"
        }
    }
}
ksp { arg("room.schemaLocation", "${projectDir}/schemas") }

val dispatchSources = fileTree("src/main") { include("**/*.kt", "**/*.java") }
val verifyInstantActionDispatch by tasks.registering {
    group = "verification"
    description = "Enforces direct Instant Actions integrations and allows only the verified external buttons."
    inputs.files(dispatchSources).withPathSensitivity(PathSensitivity.RELATIVE)
    doLast {
        val screenInput = Regex("\\b(?:ACTION_(?:CLICK|LONG_CLICK|CONTEXT_CLICK)|dispatchGesture)\\b")
        val actionInput = Regex("\\b(?:performAction|performGlobalAction|performClick|sendKeyEvent|Composer|Instrumentation|UiAutomation|ProcessBuilder)\\b|\\binput\\s+(?:tap|swipe|keyevent)\\b")
        val violations = dispatchSources.files.flatMap { file ->
            val path = file.relativeTo(projectDir).invariantSeparatorsPath
            val composer = path == "src/main/kotlin/com/doview/androidmods/platform/Composer.kt"
            val shizuku = path == "src/main/kotlin/dev/patrickgold/florisboard/mods/recovery/ShizukuRecovery.kt"
            file.readLines().mapIndexedNotNull { index, line ->
                val sendClick = composer && line.trim() == "private fun clickVerifiedSendButton(button: AccessibilityNodeInfo): Boolean = button.performAction(AccessibilityNodeInfo.ACTION_CLICK)"
                val shizukuStart = shizuku && line.trim() == "private fun pressWirelessStart(button: AccessibilityNodeInfo): Boolean = button.performAction(AccessibilityNodeInfo.ACTION_CLICK)"
                val forbidden = (screenInput.containsMatchIn(line) && !sendClick && !shizukuStart) ||
                    ("/androidmods/actions/" in path && actionInput.containsMatchIn(line))
                if (forbidden) "$path:${index + 1}" else null
            }
        }
        check(violations.isEmpty()) { "Use a supported intent, shortcut, or API for Instant Actions.\n" + violations.joinToString("\n") }
    }
}
tasks.named("preBuild") { dependsOn(verifyInstantActionDispatch) }

tasks.withType<Test>().configureEach {
    val cases = rootProject.file("tools/instant-actions-eval/cases.json")
    val report = providers.gradleProperty("actionEvalResult").orNull.orEmpty()
    inputs.file(cases).withPathSensitivity(PathSensitivity.RELATIVE)
    systemProperty("actionEvalCases", cases.absolutePath)
    systemProperty("actionEvalResult", report)
    systemProperty("actionEvalCase", providers.gradleProperty("actionEvalCase").orNull.orEmpty())
}

dependencies {
    implementation("org.eclipse.jgit:org.eclipse.jgit.ssh.jsch:7.8.1.202611041320-r") {
        exclude(group = "com.jcraft", module = "jsch")
    }
    implementation("com.github.mwiede:jsch:2.28.9")
    implementation(project(":core"))
    implementation(platform("androidx.compose:compose-bom:2026.03.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
    implementation("androidx.core:core-ktx:1.18.0")
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    implementation("androidx.datastore:datastore:1.3.0")
    implementation("androidx.room:room-runtime:2.8.4")
    implementation("androidx.room:room-paging:2.8.4")
    implementation("androidx.paging:paging-compose:3.5.3")
    ksp("androidx.room:room-compiler:2.8.4")
    implementation("com.squareup.okhttp3:okhttp:5.3.0")
    implementation(files("libs/android-vad-webrtc-v2.0.10-release.aar"))
    testImplementation(kotlin("test-junit"))
    testImplementation("com.squareup.okhttp3:mockwebserver:5.3.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test:runner:1.7.0")
}
