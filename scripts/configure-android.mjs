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

patchBuildGradle();
patchAndroidManifest();
patchIconBackground();
