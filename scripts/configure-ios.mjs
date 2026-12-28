import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const iosAppDir = path.join(rootDir, 'ios', 'App');
const infoPlistPath = path.join(iosAppDir, 'App', 'Info.plist');
const pbxprojPath = path.join(iosAppDir, 'App.xcodeproj', 'project.pbxproj');

const packageJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

const rawBuildNumber = (process.env.IOS_BUILD_NUMBER || '1').trim();
if (!/^\d+$/.test(rawBuildNumber) || Number(rawBuildNumber) < 1) {
  throw new Error(`Invalid IOS_BUILD_NUMBER "${rawBuildNumber}". Expected a positive integer.`);
}
const buildNumber = String(Number(rawBuildNumber));

const marketingVersion = (process.env.IOS_MARKETING_VERSION || packageJson.version || '1.0.0').trim();
if (!marketingVersion) {
  throw new Error('IOS_MARKETING_VERSION cannot be empty.');
}

const teamId = (process.env.IOS_TEAM_ID || '').trim();
const profileName = (process.env.IOS_PROVISION_PROFILE_NAME || '').trim();
const bundleId = (process.env.IOS_BUNDLE_ID || 'com.bsrmaps.gpsplus').trim();

function assertExists(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Expected iOS project file not found: ${filePath}`);
  }
}

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapePbxString(value) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function setPlistString(plist, key, value) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(<key>${escapedKey}<\\/key>\\s*<string>)[\\s\\S]*?(<\\/string>)`);
  if (pattern.test(plist)) {
    return plist.replace(pattern, `$1${escapeXml(value)}$2`);
  }
  const insert = `\t<key>${key}</key>\n\t<string>${escapeXml(value)}</string>\n`;
  return plist.replace(/<\/dict>\s*<\/plist>/, `${insert}</dict>\n</plist>`);
}

function setPlistBool(plist, key, boolVal) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tag = boolVal ? '<true/>' : '<false/>';
  const pattern = new RegExp(`(<key>${escapedKey}<\\/key>\\s*)(<true\\/>|<false\\/>)`);
  if (pattern.test(plist)) {
    return plist.replace(pattern, `$1${tag}`);
  }
  const insert = `\t<key>${key}</key>\n\t${tag}\n`;
  return plist.replace(/<\/dict>\s*<\/plist>/, `${insert}</dict>\n</plist>`);
}

function setPlistStringArray(plist, key, items) {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const arrayBody = items.map((item) => `\t\t<string>${escapeXml(item)}</string>`).join('\n');
  const arrayXml = `<array>\n${arrayBody}\n\t</array>`;
  const pattern = new RegExp(`(<key>${escapedKey}<\\/key>\\s*)<array>[\\s\\S]*?<\\/array>`);
  if (pattern.test(plist)) {
    return plist.replace(pattern, `$1${arrayXml}`);
  }
  const insert = `\t<key>${key}</key>\n\t${arrayXml}\n`;
  return plist.replace(/<\/dict>\s*<\/plist>/, `${insert}</dict>\n</plist>`);
}

function patchInfoPlist() {
  assertExists(infoPlistPath);
  let plist = fs.readFileSync(infoPlistPath, 'utf8');

  if (!/<\/dict>\s*<\/plist>/.test(plist)) {
    throw new Error('Malformed Info.plist: missing closing </dict></plist>');
  }

  // App display name
  plist = setPlistString(plist, 'CFBundleDisplayName', 'GPS Plus');

  // Lock iPhone and iPad to portrait orientation (consistent with Android)
  plist = setPlistStringArray(plist, 'UISupportedInterfaceOrientations', [
    'UIInterfaceOrientationPortrait',
  ]);
  plist = setPlistStringArray(plist, 'UISupportedInterfaceOrientations~ipad', [
    'UIInterfaceOrientationPortrait',
  ]);

  // Mandatory Apple privacy usage descriptions
  plist = setPlistString(
    plist,
    'NSLocationWhenInUseUsageDescription',
    'GPS Plus, saha ölçümü yapmak ve harita üzerinde konumunuzu göstermek için konum erişimine ihtiyaç duyar.'
  );
  plist = setPlistString(
    plist,
    'NSCameraUsageDescription',
    'GPS Plus, ölçüm noktalarına saha fotoğrafı eklemek için kamera erişimine ihtiyaç duyar.'
  );
  plist = setPlistString(
    plist,
    'NSPhotoLibraryUsageDescription',
    'GPS Plus, ölçüm noktalarına galeriden fotoğraf eklemek için fotoğraf arşivi erişimine ihtiyaç duyar.'
  );

  // Skip manual App Store export compliance prompt (app uses standard OS HTTPS only)
  plist = setPlistBool(plist, 'ITSAppUsesNonExemptEncryption', false);

  fs.writeFileSync(infoPlistPath, plist, 'utf8');
  console.log('Patched Info.plist (display name, portrait lock, privacy descriptions, encryption declaration)');
}

function patchPbxproj() {
  assertExists(pbxprojPath);
  let pbx = fs.readFileSync(pbxprojPath, 'utf8');

  // Update version & build number on App configurations
  if (!/CURRENT_PROJECT_VERSION\s*=/.test(pbx)) {
    throw new Error('Could not find CURRENT_PROJECT_VERSION in project.pbxproj');
  }
  pbx = pbx.replace(/CURRENT_PROJECT_VERSION\s*=\s*[^;]+;/g, `CURRENT_PROJECT_VERSION = ${buildNumber};`);

  if (!/MARKETING_VERSION\s*=/.test(pbx)) {
    throw new Error('Could not find MARKETING_VERSION in project.pbxproj');
  }
  pbx = pbx.replace(/MARKETING_VERSION\s*=\s*[^;]+;/g, `MARKETING_VERSION = ${marketingVersion};`);

  // Ensure Release App target uses manual signing when CI provides Team ID & Profile Name
  if (teamId && profileName) {
    const releaseTargetPattern =
      /(buildSettings\s*=\s*\{[^}]*INFOPLIST_FILE\s*=\s*App\/Info\.plist;[^}]*\};\s*name\s*=\s*Release;)/;
    if (!releaseTargetPattern.test(pbx)) {
      throw new Error('Could not locate App target Release buildSettings block in project.pbxproj');
    }

    pbx = pbx.replace(releaseTargetPattern, (block) => {
      let updated = block;

      updated = updated.replace(/CODE_SIGN_STYLE\s*=\s*[^;]+;/, 'CODE_SIGN_STYLE = Manual;');
      if (!/CODE_SIGN_STYLE\s*=/.test(updated)) {
        updated = updated.replace(
          'buildSettings = {',
          'buildSettings = {\n\t\t\t\tCODE_SIGN_STYLE = Manual;'
        );
      }

      const setOrInsert = (key, value) => {
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:"?)${escapedKey}(?:"?)\\s*=\\s*[^;]+;`);
        const formattedKey = key.includes('[') ? `"${key}"` : key;
        const entry = `${formattedKey} = "${escapePbxString(value)}";`;
        if (re.test(updated)) {
          updated = updated.replace(re, entry);
        } else {
          updated = updated.replace('buildSettings = {', `buildSettings = {\n\t\t\t\t${entry}`);
        }
      };

      setOrInsert('PRODUCT_BUNDLE_IDENTIFIER', bundleId);
      setOrInsert('DEVELOPMENT_TEAM', teamId);
      setOrInsert('PROVISIONING_PROFILE_SPECIFIER', profileName);
      setOrInsert('CODE_SIGN_IDENTITY', 'Apple Distribution');
      setOrInsert('CODE_SIGN_IDENTITY[sdk=iphoneos*]', 'Apple Distribution');

      return updated;
    });

    console.log(
      `Patched project.pbxproj App Release signing (team=${teamId}, profile=${profileName}, bundleId=${bundleId})`
    );
  } else {
    console.log('Skipped manual signing patch (IOS_TEAM_ID / IOS_PROVISION_PROFILE_NAME not set)');
  }

  fs.writeFileSync(pbxprojPath, pbx, 'utf8');
  console.log(`Patched project.pbxproj versions (MARKETING_VERSION=${marketingVersion}, CURRENT_PROJECT_VERSION=${buildNumber})`);
}

patchInfoPlist();
patchPbxproj();
