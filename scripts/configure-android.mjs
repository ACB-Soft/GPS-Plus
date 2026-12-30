import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const androidDir = path.join(rootDir, 'android');
const appDir = path.join(androidDir, 'app');
const buildGradlePath = path.join(appDir, 'build.gradle');
const manifestPath = path.join(appDir, 'src', 'main', 'AndroidManifest.xml');
const iconBgPath = path.join(appDir, 'src', 'main', 'res', 'values', 'ic_launcher_background.xml');

const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

const rawVersionCode = (process.env.ANDROID_VERSION_CODE || '1').trim();
if (!/^\d+$/.test(rawVersionCode) || Number(rawVersionCode) < 1) {
  throw new Error(`Invalid ANDROID_VERSION_CODE "${rawVersionCode}". Expected a positive integer.`);
}
const versionCode = Number(rawVersionCode);

const versionName = (process.env.ANDROID_VERSION_NAME || packageJson.version || '1.0.0').trim();
if (!versionName) {
  throw new Error('ANDROID_VERSION_NAME cannot be empty.');
}
const escapedVersionName = versionName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

function assertExists(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Expected Android project file not found: ${filePath}`);
  }
}

function patchBuildGradle() {
  assertExists(buildGradlePath);
  let gradle = fs.readFileSync(buildGradlePath, 'utf8');

  // Update versionCode and versionName inside defaultConfig
  if (!/versionCode\s+\d+/.test(gradle)) {
    throw new Error('Could not find versionCode in android/app/build.gradle');
  }
  gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`);

  if (!/versionName\s+"[^"]*"/.test(gradle)) {
    throw new Error('Could not find versionName in android/app/build.gradle');
  }
  gradle = gradle.replace(/versionName\s+"[^"]*"/, `versionName "${escapedVersionName}"`);

  // Add release signingConfigs bound strictly to environment variables
  if (!/signingConfigs\s*\{/.test(gradle)) {
    const signingBlock = `    signingConfigs {
        release {
            def keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
            if (keystorePath) {
                storeFile file(keystorePath)
                storePassword System.getenv("KEYSTORE_PASSWORD")
                keyAlias System.getenv("KEY_ALIAS")
                keyPassword System.getenv("KEY_PASSWORD")
            }
        }
    }
`;
    const buildTypesAnchor = /(\s*buildTypes\s*\{)/;
    if (!buildTypesAnchor.test(gradle)) {
      throw new Error('Could not find buildTypes block in android/app/build.gradle');
    }
    gradle = gradle.replace(buildTypesAnchor, `\n${signingBlock}$1`);
  }

  // Wire signingConfig signingConfigs.release into buildTypes.release
  if (!/signingConfig\s+signingConfigs\.release/.test(gradle)) {
    const releaseAnchor = /(buildTypes\s*\{\s*release\s*\{)/;
    if (!releaseAnchor.test(gradle)) {
      throw new Error('Could not find buildTypes.release block in android/app/build.gradle');
    }
    gradle = gradle.replace(
      releaseAnchor,
      `$1\n            if (System.getenv("ANDROID_KEYSTORE_PATH")) {\n                signingConfig signingConfigs.release\n            }`
    );
  }

  fs.writeFileSync(buildGradlePath, gradle, 'utf8');
  console.log(`Patched android/app/build.gradle (versionCode=${versionCode}, versionName=${versionName})`);
}

function patchAndroidManifest() {
  assertExists(manifestPath);
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  // Lock MainActivity to portrait orientation
  if (/android:name="\.MainActivity"/.test(manifest)) {
    manifest = manifest.replace(/<activity\b([\s\S]*?)>/, (match) => {
      if (!/android:name="\.MainActivity"/.test(match)) {
        return match;
      }
      if (/android:screenOrientation="[^"]*"/.test(match)) {
        return match.replace(/android:screenOrientation="[^"]*"/, 'android:screenOrientation="portrait"');
      }
      return match.replace('<activity', '<activity\n            android:screenOrientation="portrait"');
    });
  } else {
    throw new Error('Could not find .MainActivity in AndroidManifest.xml');
  }

  // Register KML/KMZ file open intent filters inside .MainActivity
  if (!manifest.includes('application/vnd.google-earth.kml+xml')) {
    const kmlIntentFilters = `
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:mimeType="application/vnd.google-earth.kml+xml" />
                <data android:mimeType="application/vnd.google-earth.kmz" />
            </intent-filter>
            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="content" />
                <data android:scheme="file" />
                <data android:host="*" />
                <data android:mimeType="*/*" />
                <data android:pathPattern=".*\\.kml" />
                <data android:pathPattern=".*\\..*\\.kml" />
                <data android:pathPattern=".*\\..*\\..*\\.kml" />
                <data android:pathPattern=".*\\..*\\..*\\..*\\.kml" />
                <data android:pathPattern=".*\\.KML" />
                <data android:pathPattern=".*\\..*\\.KML" />
                <data android:pathPattern=".*\\.kmz" />
                <data android:pathPattern=".*\\..*\\.kmz" />
                <data android:pathPattern=".*\\..*\\..*\\.kmz" />
                <data android:pathPattern=".*\\..*\\..*\\..*\\.kmz" />
                <data android:pathPattern=".*\\.KMZ" />
                <data android:pathPattern=".*\\..*\\.KMZ" />
            </intent-filter>`;
    const activityCloseAnchor = /(<activity\b[\s\S]*?android:name="\.MainActivity"[\s\S]*?)(\s*<\/activity>)/;
    if (!activityCloseAnchor.test(manifest)) {
      throw new Error('Could not find closing </activity> tag for .MainActivity');
    }
    manifest = manifest.replace(activityCloseAnchor, `$1${kmlIntentFilters}$2`);
  }

  // Required permissions for GPS, camera capture, haptics, and network
  const permissions = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_COARSE_LOCATION',
    'android.permission.ACCESS_FINE_LOCATION',
    'android.permission.CAMERA',
    'android.permission.VIBRATE',
  ];

  // Optional hardware features so devices without dedicated GPS/camera remain eligible
  const features = [
    { name: 'android.hardware.location.gps', required: 'false' },
    { name: 'android.hardware.camera', required: 'false' },
  ];

  const additions = [];
  for (const permission of permissions) {
    if (!manifest.includes(`android:name="${permission}"`)) {
      additions.push(`    <uses-permission android:name="${permission}" />`);
    }
  }
  for (const feature of features) {
    if (!manifest.includes(`android:name="${feature.name}"`)) {
      additions.push(`    <uses-feature android:name="${feature.name}" android:required="${feature.required}" />`);
    }
  }

  if (additions.length > 0) {
    if (!manifest.includes('</manifest>')) {
      throw new Error('Malformed AndroidManifest.xml: missing </manifest>');
    }
    manifest = manifest.replace('</manifest>', `${additions.join('\n')}\n</manifest>`);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Patched AndroidManifest.xml (portrait orientation, GPS/camera/vibrate permissions)');
}

function patchIconBackground() {
  if (!fs.existsSync(iconBgPath)) {
    return;
  }
  const xml = `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#e2e8f0</color>\n</resources>\n`;
  fs.writeFileSync(iconBgPath, xml, 'utf8');
  console.log('Updated ic_launcher_background.xml to #e2e8f0');
}

function patchStylesXml() {
  const stylesPath = path.join(appDir, 'src', 'main', 'res', 'values', 'styles.xml');
  if (!fs.existsSync(stylesPath)) {
    return;
  }
  let xml = fs.readFileSync(stylesPath, 'utf8');
  if (!xml.includes('android:windowBackground')) {
    const target = /(<style\s+name="AppTheme\.NoActionBar"[^>]*>)/;
    if (target.test(xml)) {
      xml = xml.replace(
        target,
        `$1\n        <item name="android:windowBackground">#e2e8f0</item>\n        <item name="android:statusBarColor">#e2e8f0</item>\n        <item name="android:navigationBarColor">#e2e8f0</item>\n        <item name="android:windowLightStatusBar">true</item>`
      );
      fs.writeFileSync(stylesPath, xml, 'utf8');
      console.log('Patched styles.xml with light #e2e8f0 system bar colors');
    }
  }
}

function findMainActivityJava(dir) {
  if (!fs.existsSync(dir)) {
    return null;
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findMainActivityJava(fullPath);
      if (found) return found;
    } else if (entry.name === 'MainActivity.java') {
      return fullPath;
    }
  }
  return null;
}

function patchMainActivity() {
  const javaRoot = path.join(appDir, 'src', 'main', 'java');
  const mainActivityPath = findMainActivityJava(javaRoot);
  if (!mainActivityPath) {
    throw new Error(`Could not find MainActivity.java under ${javaRoot}`);
  }

  const existing = fs.readFileSync(mainActivityPath, 'utf8');
  const packageMatch = existing.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
  if (!packageMatch) {
    throw new Error(`Could not parse package declaration in ${mainActivityPath}`);
  }
  const packageName = packageMatch[1];

  const mainActivityJava = `package ${packageName};

import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int SYSTEM_BAR_BG_COLOR = Color.parseColor("#e2e8f0");
    private static final int GAME_SYSTEM_BAR_BG_COLOR = Color.parseColor("#1e293b");
    private static final int MAX_IMPORT_BYTES = 25 * 1024 * 1024;

    private volatile String pendingFileJson = null;
    private volatile boolean pageLoaded = false;
    private boolean initialized = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        final View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(SYSTEM_BAR_BG_COLOR);

        // Dark status and navigation bar icons on light #e2e8f0 background
        applyLightSystemBarAppearance(decorView);

        // Apply native system bar, display cutout, and IME insets so WebView never overlaps status/nav bars
        final View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(SYSTEM_BAR_BG_COLOR);
            ViewCompat.setOnApplyWindowInsetsListener(contentView, (v, insets) -> {
                Insets systemBars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
                int bottomPadding = Math.max(systemBars.bottom, ime.bottom);
                v.setPadding(systemBars.left, systemBars.top, systemBars.right, bottomPadding);

                // Zero out consumed insets so WebView does not apply duplicate CSS safe-area padding
                return new WindowInsetsCompat.Builder(insets)
                    .setInsets(
                        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(),
                        Insets.NONE
                    )
                    .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
                    .build();
            });
            ViewCompat.requestApplyInsets(contentView);
        }

        // Attach orientation and share bridges
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new OrientationBridge(), "AndroidOrientation");
            getBridge().getWebView().addJavascriptInterface(new ShareBridge(), "AndroidShare");
        }

        // Route hardware/gesture Back button through WebView history (matches PWA popstate navigation)
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });

        // Deliver queued KML/KMZ files as soon as the WebView finishes loading
        if (getBridge() != null) {
            getBridge().addWebViewListener(new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    pageLoaded = true;
                    deliverPendingFile();
                }
            });
        }

        initialized = true;
        handleIncomingIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (initialized) {
            handleIncomingIntent(intent);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        applyLightSystemBarAppearance(getWindow().getDecorView());
        if (pageLoaded) {
            deliverPendingFile();
        }
    }

    private void handleIncomingIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        final Uri uri = intent.getData();
        if (uri == null) {
            return;
        }

        final String intentMime = intent.getType();
        // Clear action so configuration changes do not re-import the same file
        intent.setAction(Intent.ACTION_MAIN);
        intent.setData(null);

        new Thread(() -> {
            try {
                ContentResolver resolver = getContentResolver();
                String fileName = resolveDisplayName(resolver, uri);
                String mimeType = intentMime != null ? intentMime : resolver.getType(uri);
                String lowerName = fileName != null ? fileName.toLowerCase() : "";
                String lowerMime = mimeType != null ? mimeType.toLowerCase() : "";

                boolean looksSupported =
                    lowerName.endsWith(".kml") ||
                    lowerName.endsWith(".kmz") ||
                    lowerMime.contains("google-earth") ||
                    lowerMime.equals("application/zip") ||
                    lowerMime.equals("application/x-zip-compressed");

                if (!looksSupported && !lowerMime.equals("application/octet-stream")) {
                    return;
                }

                byte[] bytes = readBytesWithLimit(resolver, uri, MAX_IMPORT_BYTES);
                if (bytes == null || bytes.length == 0) {
                    return;
                }

                JSONObject json = new JSONObject();
                json.put("fileName", fileName != null && !fileName.isEmpty() ? fileName : "import.kml");
                json.put("mimeType", mimeType != null ? mimeType : "");
                json.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));

                pendingFileJson = json.toString();
                runOnUiThread(this::deliverPendingFile);
            } catch (Exception ignored) {
                // Ignore unreadable or oversized external URIs gracefully
            }
        }).start();
    }

    private void deliverPendingFile() {
        final String payloadJson = pendingFileJson;
        if (payloadJson == null || getBridge() == null) {
            return;
        }
        final WebView webView = getBridge().getWebView();
        if (webView == null || !pageLoaded) {
            return;
        }
        pendingFileJson = null;
        final String js =
            "window.__PENDING_NATIVE_FILE__ = " + payloadJson + ";" +
            "if (window.__GPSPLUS_FILE_LISTENER_READY__) {" +
            "  window.dispatchEvent(new CustomEvent('gpsplus:open-file', { detail: window.__PENDING_NATIVE_FILE__ }));" +
            "}";
        webView.evaluateJavascript(js, null);
    }

    private String resolveDisplayName(ContentResolver resolver, Uri uri) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    return cursor.getString(idx);
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return uri.getLastPathSegment();
    }

    private byte[] readBytesWithLimit(ContentResolver resolver, Uri uri, int maxBytes) throws Exception {
        InputStream in = resolver.openInputStream(uri);
        if (in == null) {
            return null;
        }
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while ((read = stream.read(buffer)) != -1) {
                total += read;
                if (total > maxBytes) {
                    return null;
                }
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    @Override
    public void onDestroy() {
        applySystemBarTheme(false);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        super.onDestroy();
    }

    private final class OrientationBridge {
        @JavascriptInterface
        public void setOrientation(String mode) {
            final boolean useLandscape = "landscape".equalsIgnoreCase(mode);
            final int target = useLandscape
                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
            runOnUiThread(() -> {
                applySystemBarTheme(useLandscape);
                setRequestedOrientation(target);
            });
        }
    }

    private final class ShareBridge {
        @JavascriptInterface
        public void share(String title, String text) {
            final String safeTitle = title != null ? title : "";
            final String safeText = text != null ? text : "";
            if (safeText.isEmpty()) {
                return;
            }
            runOnUiThread(() -> {
                try {
                    Intent sendIntent = new Intent(Intent.ACTION_SEND);
                    sendIntent.setType("text/plain");
                    if (!safeTitle.isEmpty()) {
                        sendIntent.putExtra(Intent.EXTRA_SUBJECT, safeTitle);
                    }
                    sendIntent.putExtra(Intent.EXTRA_TEXT, safeText);
                    Intent chooser = Intent.createChooser(sendIntent, safeTitle.isEmpty() ? null : safeTitle);
                    startActivity(chooser);
                } catch (Throwable ignored) {
                }
            });
        }
    }

    private void applySystemBarTheme(boolean useDarkGameBar) {
        int bgColor = useDarkGameBar ? GAME_SYSTEM_BAR_BG_COLOR : SYSTEM_BAR_BG_COLOR;
        final View decorView = getWindow().getDecorView();
        decorView.setBackgroundColor(bgColor);
        final View contentView = findViewById(android.R.id.content);
        if (contentView != null) {
            contentView.setBackgroundColor(bgColor);
        }
        getWindow().setStatusBarColor(bgColor);
        getWindow().setNavigationBarColor(bgColor);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), decorView);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!useDarkGameBar);
            controller.setAppearanceLightNavigationBars(!useDarkGameBar);
        }
    }

    private void applyLightSystemBarAppearance(View decorView) {
        applySystemBarTheme(false);
    }
}
`;

  fs.writeFileSync(mainActivityPath, mainActivityJava, 'utf8');
  console.log(`Patched ${path.relative(rootDir, mainActivityPath)} (native system bar insets + back button history handler)`);
}

patchBuildGradle();
patchAndroidManifest();
patchIconBackground();
patchStylesXml();
patchMainActivity();
