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

  // Allow landscape declarations in Info.plist solely for the games modal;
  // AppDelegate.supportedInterfaceOrientationsFor enforces portrait everywhere else.
  plist = setPlistStringArray(plist, 'UISupportedInterfaceOrientations', [
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
  ]);
  plist = setPlistStringArray(plist, 'UISupportedInterfaceOrientations~ipad', [
    'UIInterfaceOrientationPortrait',
    'UIInterfaceOrientationPortraitUpsideDown',
    'UIInterfaceOrientationLandscapeLeft',
    'UIInterfaceOrientationLandscapeRight',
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

  // Support opening KML/KMZ documents from Files, Mail, WhatsApp, Drive, etc.
  plist = setPlistBool(plist, 'LSSupportsOpeningDocumentsInPlace', true);

  if (!plist.includes('<key>CFBundleDocumentTypes</key>')) {
    const docTypesXml = `\t<key>CFBundleDocumentTypes</key>
\t<array>
\t\t<dict>
\t\t\t<key>CFBundleTypeName</key>
\t\t\t<string>Google Earth KML Document</string>
\t\t\t<key>CFBundleTypeRole</key>
\t\t\t<string>Viewer</string>
\t\t\t<key>LSHandlerRank</key>
\t\t\t<string>Alternate</string>
\t\t\t<key>LSItemContentTypes</key>
\t\t\t<array>
\t\t\t\t<string>com.google.earth.kml</string>
\t\t\t</array>
\t\t</dict>
\t\t<dict>
\t\t\t<key>CFBundleTypeName</key>
\t\t\t<string>Google Earth KMZ Document</string>
\t\t\t<key>CFBundleTypeRole</key>
\t\t\t<string>Viewer</string>
\t\t\t<key>LSHandlerRank</key>
\t\t\t<string>Alternate</string>
\t\t\t<key>LSItemContentTypes</key>
\t\t\t<array>
\t\t\t\t<string>com.google.earth.kmz</string>
\t\t\t</array>
\t\t</dict>
\t</array>
`;
    plist = plist.replace(/<\/dict>\s*<\/plist>/, `${docTypesXml}</dict>\n</plist>`);
  }

  if (!plist.includes('<key>UTImportedTypeDeclarations</key>')) {
    const utiXml = `\t<key>UTImportedTypeDeclarations</key>
\t<array>
\t\t<dict>
\t\t\t<key>UTTypeIdentifier</key>
\t\t\t<string>com.google.earth.kml</string>
\t\t\t<key>UTTypeDescription</key>
\t\t\t<string>Google Earth KML Document</string>
\t\t\t<key>UTTypeConformsTo</key>
\t\t\t<array>
\t\t\t\t<string>public.xml</string>
\t\t\t\t<string>public.data</string>
\t\t\t</array>
\t\t\t<key>UTTypeTagSpecification</key>
\t\t\t<dict>
\t\t\t\t<key>public.filename-extension</key>
\t\t\t\t<array>
\t\t\t\t\t<string>kml</string>
\t\t\t\t\t<string>KML</string>
\t\t\t\t</array>
\t\t\t\t<key>public.mime-type</key>
\t\t\t\t<string>application/vnd.google-earth.kml+xml</string>
\t\t\t</dict>
\t\t</dict>
\t\t<dict>
\t\t\t<key>UTTypeIdentifier</key>
\t\t\t<string>com.google.earth.kmz</string>
\t\t\t<key>UTTypeDescription</key>
\t\t\t<string>Google Earth KMZ Document</string>
\t\t\t<key>UTTypeConformsTo</key>
\t\t\t<array>
\t\t\t\t<string>public.zip-archive</string>
\t\t\t\t<string>public.data</string>
\t\t\t</array>
\t\t\t<key>UTTypeTagSpecification</key>
\t\t\t<dict>
\t\t\t\t<key>public.filename-extension</key>
\t\t\t\t<array>
\t\t\t\t\t<string>kmz</string>
\t\t\t\t\t<string>KMZ</string>
\t\t\t\t</array>
\t\t\t\t<key>public.mime-type</key>
\t\t\t\t<string>application/vnd.google-earth.kmz</string>
\t\t\t</dict>
\t\t</dict>
\t</array>
`;
    plist = plist.replace(/<\/dict>\s*<\/plist>/, `${utiXml}</dict>\n</plist>`);
  }

  fs.writeFileSync(infoPlistPath, plist, 'utf8');
  console.log('Patched Info.plist (display name, portrait lock, privacy descriptions, encryption declaration, KML/KMZ document types)');
}

function patchAppDelegate() {
  const appDelegatePath = path.join(iosAppDir, 'App', 'AppDelegate.swift');
  assertExists(appDelegatePath);
  let swift = fs.readFileSync(appDelegatePath, 'utf8');

  if (!swift.includes('static var allowLandscape')) {
    const classAnchor = /(class\s+AppDelegate:\s*UIResponder,\s*UIApplicationDelegate\s*\{)/;
    if (!classAnchor.test(swift)) {
      throw new Error('Could not find AppDelegate class declaration in AppDelegate.swift');
    }
    swift = swift.replace(
      classAnchor,
      `$1\n    static var allowLandscape = false\n\n    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {\n        return AppDelegate.allowLandscape ? .landscape : .portrait\n    }\n`
    );
    fs.writeFileSync(appDelegatePath, swift, 'utf8');
    console.log('Patched AppDelegate.swift (portrait default, landscape only for games modal)');
  }
}

function patchSceneDelegate() {
  const sceneDelegatePath = path.join(iosAppDir, 'App', 'SceneDelegate.swift');
  assertExists(sceneDelegatePath);

  const swift = `import UIKit
import WebKit
import Capacitor

private final class OrientationMessageHandler: NSObject, WKScriptMessageHandler {
    weak var window: UIWindow?

    init(window: UIWindow?) {
        self.window = window
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let mode = message.body as? String else { return }
        let useLandscape = (mode == "landscape")
        AppDelegate.allowLandscape = useLandscape

        DispatchQueue.main.async {
            self.window?.backgroundColor = useLandscape
                ? UIColor(red: 30.0/255.0, green: 41.0/255.0, blue: 59.0/255.0, alpha: 1.0)
                : UIColor(red: 226.0/255.0, green: 232.0/255.0, blue: 240.0/255.0, alpha: 1.0)
            let mask: UIInterfaceOrientationMask = useLandscape ? .landscapeRight : .portrait
            if #available(iOS 16.0, *) {
                self.window?.rootViewController?.setNeedsUpdateOfSupportedInterfaceOrientations()
                if let windowScene = self.window?.windowScene {
                    windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
                }
            } else {
                let target = useLandscape ? UIInterfaceOrientation.landscapeRight.rawValue : UIInterfaceOrientation.portrait.rawValue
                UIDevice.current.setValue(target, forKey: "orientation")
                UIViewController.attemptRotationToDeviceOrientation()
            }
        }
    }
}

private final class ShareMessageHandler: NSObject, WKScriptMessageHandler {
    weak var window: UIWindow?

    init(window: UIWindow?) {
        self.window = window
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        let title = body["title"] as? String ?? ""
        let text = body["text"] as? String ?? ""
        guard !text.isEmpty else { return }

        DispatchQueue.main.async { [weak self] in
            guard let root = self?.window?.rootViewController else { return }
            let vc = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            if !title.isEmpty {
                vc.setValue(title, forKey: "subject")
            }
            if let pop = vc.popoverPresentationController {
                pop.sourceView = root.view
                pop.sourceRect = CGRect(x: root.view.bounds.midX, y: root.view.bounds.midY, width: 1, height: 1)
                pop.permittedArrowDirections = []
            }
            root.present(vc, animated: true)
        }
    }
}

private final class NativeFileBridge {
    static let shared = NativeFileBridge()
    private let maxImportBytes = 25 * 1024 * 1024
    private var pendingJson: String?
    private var retryCount = 0

    func handle(url: URL, viewController: UIViewController?) {
        let ext = url.pathExtension.lowercased()
        guard ext == "kml" || ext == "kmz" else { return }

        DispatchQueue.global(qos: .userInitiated).async {
            let scoped = url.startAccessingSecurityScopedResource()
            defer {
                if scoped {
                    url.stopAccessingSecurityScopedResource()
                }
            }

            guard let data = try? Data(contentsOf: url), !data.isEmpty, data.count <= self.maxImportBytes else {
                return
            }

            let fileName = url.lastPathComponent.isEmpty ? "import.\\(ext)" : url.lastPathComponent
            let mimeType = ext == "kmz" ? "application/vnd.google-earth.kmz" : "application/vnd.google-earth.kml+xml"
            let payload: [String: String] = [
                "fileName": fileName,
                "mimeType": mimeType,
                "base64": data.base64EncodedString()
            ]

            guard let jsonData = try? JSONSerialization.data(withJSONObject: payload),
                  let jsonString = String(data: jsonData, encoding: .utf8) else {
                return
            }

            DispatchQueue.main.async {
                self.pendingJson = jsonString
                self.retryCount = 0
                self.deliverIfReady(viewController: viewController)
            }
        }
    }

    private func deliverIfReady(viewController: UIViewController?) {
        guard pendingJson != nil else { return }
        guard let capVC = viewController as? CAPBridgeViewController,
              let webView = capVC.bridge?.webView else {
            scheduleRetry(viewController: viewController)
            return
        }

        let checkJs = "Boolean(window.__GPSPLUS_FILE_LISTENER_READY__)"
        webView.evaluateJavaScript(checkJs) { [weak self] result, _ in
            guard let self = self else { return }
            if let isReady = result as? Bool, isReady {
                guard let payload = self.pendingJson else { return }
                self.pendingJson = nil
                let js = "window.__PENDING_NATIVE_FILE__ = \\(payload); window.dispatchEvent(new CustomEvent('gpsplus:open-file', { detail: window.__PENDING_NATIVE_FILE__ }));"
                webView.evaluateJavaScript(js, completionHandler: nil)
            } else {
                self.scheduleRetry(viewController: viewController)
            }
        }
    }

    private func scheduleRetry(viewController: UIViewController?) {
        guard retryCount < 40 else { return }
        retryCount += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            self?.deliverIfReady(viewController: viewController)
        }
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var orientationHandler: OrientationMessageHandler?
    private var shareHandler: ShareMessageHandler?
    private var orientationRegistered = false
    private var orientationRetryCount = 0

    private func registerOrientationBridgeIfReady() {
        guard !orientationRegistered else { return }
        guard let capVC = window?.rootViewController as? CAPBridgeViewController,
              let webView = capVC.bridge?.webView else {
            guard orientationRetryCount < 30 else { return }
            orientationRetryCount += 1
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
                self?.registerOrientationBridgeIfReady()
            }
            return
        }

        let handler = OrientationMessageHandler(window: window)
        self.orientationHandler = handler
        let share = ShareMessageHandler(window: window)
        self.shareHandler = share
        let controller = webView.configuration.userContentController
        controller.removeScriptMessageHandler(forName: "gpsplusOrientation")
        controller.add(handler, name: "gpsplusOrientation")
        controller.removeScriptMessageHandler(forName: "gpsplusShare")
        controller.add(share, name: "gpsplusShare")
        orientationRegistered = true
    }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = CAPBridgeViewController()
        window?.makeKeyAndVisible()
        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)

        registerOrientationBridgeIfReady()

        if let urlContext = connectionOptions.urlContexts.first {
            NativeFileBridge.shared.handle(url: urlContext.url, viewController: window?.rootViewController)
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
        if let urlContext = URLContexts.first {
            NativeFileBridge.shared.handle(url: urlContext.url, viewController: window?.rootViewController)
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
`;

  fs.writeFileSync(sceneDelegatePath, swift, 'utf8');
  console.log('Patched SceneDelegate.swift (KML/KMZ open-in bridge + game-only orientation bridge)');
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
patchAppDelegate();
patchSceneDelegate();
patchPbxproj();
