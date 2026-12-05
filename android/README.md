# Collect for Android

Build with NSH 0.8.1, JDK 17, Gradle 8.11.1 and Android SDK 35. From the repository root:

```sh
android/prepare-reader.sh
gradle -p android :app:assembleDebug
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Set `NSH_BIN` to the NSH executable if it is outside PATH. The preparation script verifies the Android embedding archive and builds the bundled reader. Run it again after editing the shared components or Android reader.

The debug app uses the isolated Worker at `http://127.0.0.1:18728`. Start the repository’s local preview at that port, seed its test account, then run `adb reverse tcp:18728 tcp:18728` for the selected emulator. Open Collect, sign in, open the seeded article, and tap 收藏. Force-stop and reopen the app to verify the session, article body and favorite. Check the test account’s article using the native articles API. The release build uses HTTPS at the Collect production origin.

## Offline reading

The Android reader keeps the first list page, up to eight other recently fetched pages and the 64 most recently saved article bodies in app-private storage. Open an article online before reading its cached HTML offline. External images still depend on the image loader and connectivity.

Favorites are stored as versioned local intents before sending them. Repeated taps on the same article keep the latest requested value. The running app retries pending favorites when connectivity returns, and opening the list online after a restart also triggers replay. Signing out or receiving an expired-session response removes the cached library and pending edits before another account can use them.

Open 管理订阅 from the reader to add a feed, select its destination folder, or confirm an unsubscribe. Subscription edits require a connection. The reader sends pending favorites before confirming an unsubscribe and uses the server’s retained article list to update cached pages and opened article bodies.
