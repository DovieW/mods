# Mods

Personal tools for Android, Chromium browsers and desktop computers. Build any product from a clone of this repository. Keep the shared directory next to the apps.

| Product | Local build | License |
| --- | --- | --- |
| Android Mods | In `apps/android` with JDK 17, Android SDK 36 and Build Tools 36.0.0, run `./gradlew -PmodsAbi=arm64-v8a :core:test :app:testDebugUnitTest :app:assembleRelease`. | [Apache 2.0](apps/android/LICENSE) and [notices](apps/android/NOTICE) |
| Browser Mods | In `apps/browser` with Node 24, run `npm ci --ignore-scripts`, `npm test` and `npm run build`. Load `.output/chrome-mv3` as an unpacked extension in a test profile. | [GPLv3](apps/browser/LICENSE) and [notices](apps/browser/THIRD-PARTY-NOTICES) |
| Desktop Mods | Install Rust, Python 3.14, uv, Node 24 and Bun. Install npm dependencies in Browser and Desktop's Screenshot Tools. In `apps/desktop`, run `cargo test --locked`, `cargo build --locked --release` and `python packaging/build.py --output dist/installed --archive dist/packages`. | [GPLv3](apps/desktop/LICENSE) and [notices](apps/desktop/packaging/NOTICES.md) |
| Relay | In `services/relay`, use Python 3.13 in a virtual environment, `python -m pip install -r requirements.txt` and `python -m unittest`. Run `docker build -t mods-relay:test .` to build the container. | [MIT](services/relay/LICENSE) |

The [local actions SDK](shared/actions/README.md) provides the routine format, catalog, examples and Kotlin, TypeScript and Python implementations. Use a local action in one app or bind it to an NFC tag on Android.

The [build workflow](.github/workflows/build.yml) runs tests and builds from source on standard hosted runners. It has read access to source and no deployment credentials. Pull requests cannot sign or release software through this workflow. Successful builds on main keep test artifacts for one day. These include the unpacked extension, unsigned ARM64 APK and Desktop build components for Linux and Windows (without deployment bindings, unsuitable for installation).

Android release builds are unsigned. Use a disposable emulator for debug builds. Desktop source builds use offline updates and a placeholder for the managed Relay endpoint. Use a personal Relay for pairing. Keep signing keys, machine configuration, local histories, provider credentials and real evaluation data outside Git. When testing changes, use isolated profiles to protect existing installations.

[Shared resources](shared/LICENSE) and individual components retain their licenses. Check the nearest license and attribution files before redistributing.
