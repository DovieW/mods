plugins {
    kotlin("jvm")
    kotlin("plugin.serialization")
}
kotlin { jvmToolchain(17) }
dependencies {
    api("org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0")
    testImplementation(kotlin("test"))
}

tasks.test {
    val fixture = rootProject.file("../../shared/test-fixtures/portable-v1.json")
    inputs.file(fixture)
    systemProperty("mods.portableVector", fixture.absolutePath)
}

val actionsDir = rootProject.file("../../shared/actions")
kotlin.sourceSets.main { kotlin.srcDir(actionsDir.resolve("kotlin")) }
dependencies { api("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2") }
tasks.processResources {
    from(actionsDir) {
        include("catalog.json", "examples/connect-earbuds.json", "examples/focus.json")
        into("mods-actions")
    }
}
tasks.test {
    inputs.dir(actionsDir.resolve("tests"))
    systemProperty("mods.actions", actionsDir.absolutePath)
}
