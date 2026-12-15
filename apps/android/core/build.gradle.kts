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
