import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const PLATFORMS = ["android", "windows", "linux", "macos", "ios"] as const;

export type Platform = (typeof PLATFORMS)[number];

const HOSTS = {
  windows: ["win32", "Windows"],
  linux: ["linux", "Linux"],
  macos: ["darwin", "a Mac"],
  ios: ["darwin", "a Mac"],
} as const;

// The name that Qt gives to the folder of each one.
const ANDROID_QT = {
  "arm64-v8a": "android_arm64_v8a",
  "armeabi-v7a": "android_armv7",
  x86: "android_x86",
  x86_64: "android_x86_64",
} as const;

const DESKTOP_QT = { windows: "msvc2022_64", linux: "gcc_64", macos: "macos" } as const;

const settingsSchema = z.strictObject({
  qt: z
    .string({ error: 'Add the version of Qt, such as "qt": "6.12.1"' })
    .regex(/^6\.([89]|\d\d)\.\d{1,2}$/, "Give the full version of Qt, 6.8.0 or later, such as 6.12.1"),
  modules: z.array(z.string().regex(/^[a-z0-9]+$/, "Give the names of aqtinstall, such as qtmultimedia")).default([]),
  target: z
    .string()
    .regex(/^\w[\w.+-]*$/, "Give the name of a CMake target")
    .optional(),
  icon: z.string().optional(),
  androidAbis: z
    .array(z.enum(["arm64-v8a", "armeabi-v7a", "x86", "x86_64"]))
    .min(1)
    .default(["arm64-v8a"]),
});

type BuildSettings = z.infer<typeof settingsSchema>;

export type PackageKind = "apk" | "aab" | "zip" | "appimage" | "dmg" | "ipa" | "simulator";

export type BuiltPackage = {
  readonly file: string;
  readonly kind: PackageKind;
  /** In bytes. */
  readonly size: number;
  readonly sha256: string;
  /** With the key of the owner. A debug key does not count. */
  readonly signed: boolean;
};

export type BuiltApp = {
  readonly api: 1;
  readonly name: string;
  readonly version: string;
  readonly platform: Platform;
  readonly qt: string;
  readonly packages: readonly BuiltPackage[];
  /** What the person who installs a package must know. */
  readonly warnings: readonly string[];
};

type Made = { readonly path: string; readonly kind: PackageKind; readonly signed: boolean };

type Build = {
  /** The folder of CMake. */
  readonly folder: string;
  /** An empty folder for the packages. */
  readonly output: string;
  /** The folder with the app. */
  readonly source: string;
  /** A folder that only this user can open, and that goes away at the end. */
  readonly secretFolder: string;
  readonly settings: BuildSettings;
  readonly warnings: string[];
};

type ConfiguredApp = {
  readonly name: string;
  readonly version: string;
  readonly target: string;
  readonly file: string;
};

const ANDROID_KEY = ["ANDROID_KEYSTORE", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"] as const;

const WINDOWS_KEY = ["WINDOWS_CERTIFICATE", "WINDOWS_CERTIFICATE_PASSWORD"] as const;

const MACOS_KEY = ["MACOS_CERTIFICATE", "MACOS_CERTIFICATE_PASSWORD"] as const;

const APPLE_KEY = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"] as const;

const IOS_KEY = [...APPLE_KEY, "APPLE_TEAM_ID"] as const;

// A build signs no update, so its tools do not need that key either.
const UPDATE_KEY = ["QUILM_PRIVATE_KEY", "QML_OTA_PRIVATE_KEY"] as const;

const SECRETS = new Set<string>([
  ...ANDROID_KEY,
  "ANDROID_KEY_PASSWORD",
  ...WINDOWS_KEY,
  ...MACOS_KEY,
  ...IOS_KEY,
  ...UPDATE_KEY,
]);

export const isPlatform = (value: string): value is Platform => (PLATFORMS as readonly string[]).includes(value);

/** Gives null when none of them is set. A workflow gives an empty text for a secret that does not exist. */
export const readSecrets = <Name extends string>(
  names: readonly Name[],
  variables: Readonly<Record<string, string | undefined>> = process.env,
): Record<Name, string> | null => {
  const missing = names.filter((name) => !variables[name]);

  if (missing.length === names.length) return null;
  if (missing.length > 0) throw new Error(`The signature needs ${names.join(", ")}. Missing: ${missing.join(", ")}`);

  return Object.fromEntries(names.map((name) => [name, variables[name]])) as Record<Name, string>;
};

/** A build machine has the key as a file, and a secret of GitHub has its content in Base64. */
const placeKey = (build: Build, name: string, value: string, file: string) => {
  if (existsSync(value)) return resolve(value);

  const path = join(build.secretFolder, file);
  const bytes = Buffer.from(value, "base64");

  if (bytes.length === 0 || /[^A-Za-z0-9+/=\s]/.test(value))
    throw new Error(`${name} must be the path of a file, or the content of the file in Base64`);

  writeFileSync(path, bytes, { mode: 0o600 });

  return path;
};

export const readSettings = (folder: string): BuildSettings => {
  const path = join(folder, "quilm.json");

  if (!existsSync(path)) throw new Error(`${path} does not exist. Make it with the version of Qt: { "qt": "6.12.1" }`);

  let content: unknown;

  try {
    content = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("quilm.json is not valid JSON");
  }

  const result = settingsSchema.safeParse(content);

  if (!result.success) throw new Error(`quilm.json is not right:\n${z.prettifyError(result.error)}`);

  return result.data;
};

/** The names that aqtinstall gives to the parts of Qt. The default is right for a platform without one. */
const getArchitectures = ({ qt, androidAbis }: BuildSettings, platform: Platform) => {
  if (platform === "android") return androidAbis.map((abi) => ANDROID_QT[abi]);
  if (platform !== "ios") return [];
  if (!Bun.semver.satisfies(qt, ">=6.12.0")) return ["ios"];

  return [process.env.APPLE_TEAM_ID ? "ios_device" : `ios_simulator_${process.arch === "arm64" ? "arm64" : "x86_64"}`];
};

/** The lines that a workflow puts in `GITHUB_OUTPUT` to install Qt. */
export const listNeeds = (folder: string, platform: Platform) => {
  const settings = readSettings(folder);
  const architectures = JSON.stringify(getArchitectures(settings, platform));

  return `qt=${settings.qt}\nmodules=${settings.modules.join(" ")}\narchitectures=${architectures}`;
};

// Most steps print what they get or keep it in a cache, so only the step that signs gets a secret. This does not stop code that looks for one.
const run = (
  [name = "", ...args]: readonly string[],
  variables: Readonly<Record<string, string>> = {},
  cwd = process.cwd(),
) => {
  const tool = Bun.which(name);

  if (!tool) throw new Error(`This computer has no ${name}. Install it, and add its folder to PATH`);

  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !SECRETS.has(key)));
  // The output of the command is only the description of the packages.
  const { exitCode } = Bun.spawnSync([tool, ...args], { cwd, env: { ...env, ...variables }, stdio: ["ignore", 2, 2] });

  if (exitCode !== 0) throw new Error(`${basename(name)} failed. Its messages are above this line`);
};

const read = (command: readonly string[]) => {
  const { exitCode, stdout } = Bun.spawnSync([...command], { stdio: ["ignore", "pipe", 2] });

  if (exitCode !== 0) throw new Error(`${command[0]} failed. Its messages are above this line`);

  return stdout.toString();
};

const find = (folder: string, pattern: string) =>
  [...new Bun.Glob(pattern).scanSync({ cwd: folder, onlyFiles: false })].map((path) => join(folder, path));

const findOne = (folder: string, pattern: string, name: string) => {
  const [path, ...others] = find(folder, pattern);

  if (!path) throw new Error(`The build made no ${name}`);
  if (others.length > 0) throw new Error(`The build made more than one ${name}. Set "target" in quilm.json`);

  return path;
};

const findQt = (platform: Platform, settings: BuildSettings) => {
  const version = settings.qt;
  const folder = process.env.QT_ROOT_DIR;
  const name =
    platform === "android" || platform === "ios" ? getArchitectures(settings, platform)[0] : DESKTOP_QT[platform];
  const example = `~/Qt/${version}/${name}`;

  if (!folder) throw new Error(`Set QT_ROOT_DIR to the folder of the Qt for ${platform}, such as ${example}`);

  const toolchain = join(folder, "lib/cmake/Qt6/qt.toolchain.cmake");

  if (!existsSync(toolchain)) throw new Error(`QT_ROOT_DIR has no Qt 6. Set it to a folder such as ${example}`);

  const file = find(join(folder, "lib/cmake/Qt6"), "Qt6ConfigVersion{,Impl}.cmake")
    .map((path) => /PACKAGE_VERSION "([\d.]+)"/.exec(readFileSync(path, "utf8"))?.[1])
    .find((found) => found !== undefined);

  if (file !== version)
    throw new Error(`quilm.json has Qt ${version}, and QT_ROOT_DIR has Qt ${file ?? "without a version"}`);

  // Without this check, only the linker finds the mistake.
  if (platform === "ios" && name !== "ios" && basename(folder) !== name)
    throw new Error(`This build needs the Qt of ${name}. Set QT_ROOT_DIR to a folder such as ${example}`);

  return toolchain;
};

const getGenerator = (platform: Platform) => {
  if (platform === "ios") return ["-G", "Xcode"];
  // On Windows, only the default generator finds Visual C++ by itself.
  if (platform === "windows" || process.env.CMAKE_GENERATOR || !Bun.which("ninja")) return [];

  return ["-G", "Ninja"];
};

const configure = (platform: Platform, build: Build, options: readonly string[] = []): ConfiguredApp => {
  const { folder, source, settings } = build;
  const hook = fileURLToPath(new URL("../cmake/app.cmake", import.meta.url));

  run([
    ...["cmake", "--fresh", "-S", source, "-B", folder],
    ...getGenerator(platform),
    "-DCMAKE_BUILD_TYPE=Release",
    `-DCMAKE_TOOLCHAIN_FILE=${findQt(platform, settings)}`,
    `-DCMAKE_PROJECT_TOP_LEVEL_INCLUDES=${hook}`,
    `-DQUILM_PLATFORM=${platform}`,
    `-DQUILM_TARGET=${settings.target ?? ""}`,
    ...options,
  ]);

  const [name = "", version = "", target = ""] = readFileSync(join(folder, "quilm-app.txt"), "utf8").split(/\r?\n/);

  return { name, version, target, file: join(build.output, `${name.replace(/[^\w.-]+/g, "-")}-${version}`) };
};

const compile = (build: Build, args: readonly string[] = [], variables: Readonly<Record<string, string>> = {}) =>
  run(["cmake", "--build", build.folder, "--config", "Release", "--parallel", ...args], variables);

/** Copies the app and its part of Qt to a folder. */
const installApp = (build: Build, prefix: string, variables: Readonly<Record<string, string>> = {}) => {
  rmSync(prefix, { recursive: true, force: true });
  run(["cmake", "--install", build.folder, "--config", "Release", "--prefix", prefix], variables);
};

const readAndroidKey = (build: Build) => {
  const secrets = readSecrets(ANDROID_KEY);

  if (secrets) {
    return {
      QT_ANDROID_KEYSTORE_PATH: placeKey(build, "ANDROID_KEYSTORE", secrets.ANDROID_KEYSTORE, "android.keystore"),
      QT_ANDROID_KEYSTORE_ALIAS: secrets.ANDROID_KEY_ALIAS,
      QT_ANDROID_KEYSTORE_STORE_PASS: secrets.ANDROID_KEYSTORE_PASSWORD,
      QT_ANDROID_KEYSTORE_KEY_PASS: process.env.ANDROID_KEY_PASSWORD || secrets.ANDROID_KEYSTORE_PASSWORD,
    };
  }

  build.warnings.push(
    "The Android packages have a debug key. Google Play refuses them, and a phone cannot update them to a build with your key.",
  );

  // Android Studio uses the same file, so a phone with one debug build accepts the next one.
  const path = join(homedir(), ".android/debug.keystore");

  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    run([
      ...["keytool", "-genkeypair", "-keystore", path, "-storepass", "android", "-keypass", "android"],
      ...["-alias", "androiddebugkey", "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000"],
      ...["-dname", "CN=Android Debug,O=Android,C=US"],
    ]);
  }

  return {
    QT_ANDROID_KEYSTORE_PATH: path,
    QT_ANDROID_KEYSTORE_ALIAS: "androiddebugkey",
    QT_ANDROID_KEYSTORE_STORE_PASS: "android",
    QT_ANDROID_KEYSTORE_KEY_PASS: "android",
  };
};

const buildAndroid = (build: Build): [ConfiguredApp, Made[]] => {
  for (const name of ["ANDROID_SDK_ROOT", "ANDROID_NDK_ROOT"])
    if (!process.env[name]) throw new Error(`Set ${name} to a folder of the Android SDK or the Android NDK`);

  const { folder, settings, warnings } = build;
  const signed = readSecrets(ANDROID_KEY) !== null;
  const key = readAndroidKey(build);
  const app = configure("android", build, [
    `-DQT_ANDROID_ABIS=${settings.androidAbis.join(";")}`,
    "-DQT_ANDROID_SIGN_APK=ON",
    "-DQT_ANDROID_SIGN_AAB=ON",
    "-DQT_NO_GLOBAL_APK_TARGET_PART_OF_ALL=ON",
  ]);
  const prefix = settings.target ? `${settings.target}_make_` : "";

  // Gradle runs in the step that signs, so only the C++ of the app builds without the key.
  compile(build);
  // Both use the same folder of Gradle, so they cannot run together.
  compile(build, ["--target", `${prefix}apk`], key);
  compile(build, ["--target", `${prefix}aab`], key);

  const made = (["apk", "aab"] as const).map((kind) => {
    const pattern = kind === "apk" ? "**/android-build*/*.apk" : "**/android-build*/build/outputs/bundle/release/*.aab";
    const path = `${app.file}-android.${kind}`;

    renameSync(findOne(folder, pattern, kind.toUpperCase()), path);

    return { path, kind, signed };
  });

  if (!read(["cmake", "-E", "tar", "tf", `${app.file}-android.apk`]).includes("/libssl"))
    warnings.push("The Android packages have no OpenSSL, so the app cannot open an address with https.");

  return [app, made];
};

// The certificates come from the environment, because other processes can read the arguments.
const SIGN_WINDOWS = `$ErrorActionPreference = "Stop"
$certificate = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($env:QUILM_CERTIFICATE, $env:QUILM_PASSWORD)
Get-ChildItem -LiteralPath $env:QUILM_FOLDER -Recurse -File | Where-Object Extension -in ".exe", ".dll" | ForEach-Object {
  if ((Get-AuthenticodeSignature -LiteralPath $_.FullName).Status -ne "NotSigned") { return }
  $signature = Set-AuthenticodeSignature -LiteralPath $_.FullName -Certificate $certificate -HashAlgorithm SHA256 -TimestampServer "http://timestamp.digicert.com"
  if ($signature.SignerCertificate.Thumbprint -ne $certificate.Thumbprint -or -not $signature.TimeStamperCertificate) {
    throw "Cannot sign $($_.Name): $($signature.StatusMessage)"
  }
}`;

const buildWindows = (build: Build): [ConfiguredApp, Made[]] => {
  const secrets = readSecrets(WINDOWS_KEY);
  const app = configure("windows", build, ["-DCMAKE_INSTALL_BINDIR=."]);
  const folder = join(build.folder, "quilm-app");
  const path = `${app.file}-windows.zip`;

  compile(build);
  installApp(build, folder);

  if (secrets) {
    const certificate = placeKey(build, "WINDOWS_CERTIFICATE", secrets.WINDOWS_CERTIFICATE, "windows.pfx");

    run(["powershell", "-NoProfile", "-NonInteractive", "-Command", SIGN_WINDOWS], {
      QUILM_CERTIFICATE: certificate,
      QUILM_PASSWORD: secrets.WINDOWS_CERTIFICATE_PASSWORD,
      QUILM_FOLDER: folder,
      // PowerShell 7 puts folders here whose modules Windows PowerShell cannot load.
      PSModulePath: "",
    });
  } else build.warnings.push("The Windows app has no signature, so Windows warns the people who open it.");

  run(["cmake", "-E", "tar", "cf", path, "--format=zip", "."], {}, folder);

  return [app, [{ path, kind: "zip", signed: secrets !== null }]];
};

const buildLinux = (build: Build): [ConfiguredApp, Made[]] => {
  const { settings, source, folder } = build;
  const icon = settings.icon
    ? join(source, settings.icon)
    : fileURLToPath(new URL("../cmake/icon.svg", import.meta.url));

  if (!existsSync(icon)) throw new Error(`The icon of quilm.json does not exist: ${settings.icon}`);

  const app = configure("linux", build, ["-DCMAKE_INSTALL_BINDIR=bin", "-DCMAKE_INSTALL_LIBDIR=lib"]);
  const appFolder = join(folder, "quilm-app");
  const path = `${app.file}-linux-${process.arch === "arm64" ? "aarch64" : "x86_64"}.AppImage`;

  compile(build);
  installApp(build, join(appFolder, "usr"));

  // An app can give its executable another name than its target.
  const executable = readFileSync(join(folder, "quilm-executable.txt"), "utf8");

  // The deployment of Qt leaves out the libraries of the system, and a plugin such as the one for X11 needs some that not every computer has.
  const plugins = new Set(find(join(appFolder, "usr"), "{plugins,qml}/**/*.so").map(dirname));

  run(
    [
      ...["linuxdeploy", "--appdir", appFolder, "--executable", join(appFolder, "usr/bin", executable)],
      ...["--create-desktop-file", "--icon-file", icon, "--icon-filename", executable, "--output", "appimage"],
      ...[...plugins].flatMap((plugin) => ["--deploy-deps-only", plugin]),
    ],
    {
      LDAI_OUTPUT: path,
      // FUSE is not in every container.
      APPIMAGE_EXTRACT_AND_RUN: "1",
      // linuxdeploy brings an old strip, which breaks on the libraries of a newer compiler.
      NO_STRIP: "1",
    },
  );
  chmodSync(path, 0o755);

  return [app, [{ path, kind: "appimage", signed: false }]];
};

/** Opens the certificate in a keychain of its own, which goes away again. */
const withCertificate = (build: Build, action: (identity: string) => void) => {
  const secrets = readSecrets(MACOS_KEY);

  if (!secrets) {
    action("");
    return false;
  }

  const certificate = placeKey(build, "MACOS_CERTIFICATE", secrets.MACOS_CERTIFICATE, "macos.p12");
  const keychain = join(build.secretFolder, "quilm.keychain-db");
  const password = crypto.randomUUID();
  const keychains = [...read(["security", "list-keychains", "-d", "user"]).matchAll(/"(.+)"/g)].map(
    ([, path = ""]) => path,
  );

  run(["security", "create-keychain", "-p", password, keychain]);

  try {
    run(["security", "set-keychain-settings", "-t", "7200", keychain]);
    run(["security", "unlock-keychain", "-p", password, keychain]);
    run([
      ...["security", "import", certificate, "-k", keychain, "-f", "pkcs12", "-T", "/usr/bin/codesign"],
      ...["-P", secrets.MACOS_CERTIFICATE_PASSWORD],
    ]);
    run(["security", "set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", password, keychain]);
    run(["security", "list-keychains", "-d", "user", "-s", keychain, ...keychains]);

    const identity = /\) ([A-F0-9]{40}) "/.exec(
      read(["security", "find-identity", "-p", "codesigning", keychain]),
    )?.[1];

    if (!identity) throw new Error("MACOS_CERTIFICATE has no certificate that can sign code");

    action(identity);
  } finally {
    run(["security", "list-keychains", "-d", "user", "-s", ...keychains]);
    run(["security", "delete-keychain", keychain]);
  }

  return true;
};

const buildMacos = (build: Build): [ConfiguredApp, Made[]] => {
  const notary = readSecrets(APPLE_KEY);
  const app = configure("macos", build);
  const folder = join(build.folder, "quilm-app");
  const path = `${app.file}-macos.dmg`;

  compile(build);

  const signed = withCertificate(build, (identity) => {
    // Without a certificate, the tool of Qt leaves a broken signature before Qt 6.11.
    installApp(build, folder, {
      QUILM_DEPLOY_OPTIONS: identity ? `-sign-for-notarization=${identity}` : "-codesign=-",
    });
    symlinkSync("/Applications", join(folder, "Applications"));
    run(["hdiutil", "create", path, "-volname", app.name, "-srcfolder", folder, "-format", "UDZO", "-ov"]);
    if (identity) run(["codesign", "--sign", identity, "--timestamp", path]);
  });

  if (signed && notary) {
    const key = placeKey(build, "APPLE_API_KEY", notary.APPLE_API_KEY, "apple.p8");

    run([
      ...["xcrun", "notarytool", "submit", path, "--wait"],
      ...["--key", key, "--key-id", notary.APPLE_API_KEY_ID, "--issuer", notary.APPLE_API_ISSUER],
    ]);
    // It also fails when Apple refused the app.
    run(["xcrun", "stapler", "staple", path]);
  } else
    build.warnings.push(
      `The macOS app is not ${signed ? "notarized" : "signed"}, so macOS blocks it until the person allows it in the settings.`,
    );

  return [app, [{ path, kind: "dmg", signed }]];
};

const exportOptions = (team: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>automatic</string>
  <key>teamID</key><string>${team}</string>
</dict>
</plist>
`;

const buildIos = (build: Build): [ConfiguredApp, Made[]] => {
  const secrets = readSecrets(IOS_KEY);

  // The project and the app of an earlier build stay there under their old names when the app gets a new one.
  rmSync(build.folder, { recursive: true, force: true });

  if (!secrets) {
    const app = configure("ios", build);
    const path = `${app.file}-ios-simulator.zip`;

    compile(build, ["--target", app.target, "--", "-sdk", "iphonesimulator", "CODE_SIGNING_ALLOWED=NO"]);
    run([
      "ditto",
      "-c",
      "-k",
      "--keepParent",
      findOne(build.folder, "**/Release-iphonesimulator/*.app", "iOS app"),
      path,
    ]);
    build.warnings.push(
      "The iOS app runs only in the iOS simulator. An app for an iPhone needs the key of App Store Connect.",
    );

    return [app, [{ path, kind: "simulator", signed: false }]];
  }

  const { APPLE_TEAM_ID: team, APPLE_API_KEY_ID: keyId, APPLE_API_ISSUER: issuer } = secrets;

  if (!/^[A-Z0-9]{10}$/.test(team)) throw new Error("APPLE_TEAM_ID must be the 10 characters of your team");

  const account = [
    ...[
      "-allowProvisioningUpdates",
      "-authenticationKeyPath",
      placeKey(build, "APPLE_API_KEY", secrets.APPLE_API_KEY, "apple.p8"),
    ],
    ...["-authenticationKeyID", keyId, "-authenticationKeyIssuerID", issuer],
  ];
  const app = configure("ios", build, [
    `-DCMAKE_XCODE_ATTRIBUTE_DEVELOPMENT_TEAM=${team}`,
    "-DCMAKE_XCODE_ATTRIBUTE_CODE_SIGN_STYLE=Automatic",
    "-DCMAKE_XCODE_GENERATE_SCHEME=ON",
  ]);
  const archive = join(build.folder, "quilm.xcarchive");
  const exported = join(build.folder, "quilm-app");
  const options = join(build.folder, "quilm-export.plist");
  const path = `${app.file}-ios.ipa`;

  rmSync(archive, { recursive: true, force: true });
  rmSync(exported, { recursive: true, force: true });
  writeFileSync(options, exportOptions(team));
  run([
    ...["xcodebuild", "archive", "-project", findOne(build.folder, "*.xcodeproj", "Xcode project")],
    ...["-scheme", app.target, "-configuration", "Release", "-destination", "generic/platform=iOS"],
    ...["-archivePath", archive, ...account],
  ]);
  run([
    ...["xcodebuild", "-exportArchive", "-archivePath", archive, "-exportPath", exported],
    ...["-exportOptionsPlist", options, ...account],
  ]);
  renameSync(findOne(exported, "*.ipa", "IPA"), path);

  return [app, [{ path, kind: "ipa", signed: true }]];
};

const BUILDERS = {
  android: buildAndroid,
  windows: buildWindows,
  linux: buildLinux,
  macos: buildMacos,
  ios: buildIos,
};

/** Builds the app of `source` on this computer, and writes its packages and `build.json` to `build/packages/<platform>`. */
export const buildApp = (source: string, platform: Platform): BuiltApp => {
  const [host, hostName] = platform === "android" ? [] : HOSTS[platform];

  if (host && host !== process.platform) throw new Error(`A build for ${platform} needs ${hostName}`);

  const settings = readSettings(source);

  if (!existsSync(join(source, "CMakeLists.txt"))) throw new Error(`${source} has no CMakeLists.txt`);

  const output = resolve(source, "build/packages", platform);
  const secretFolder = mkdtempSync(join(tmpdir(), "quilm-build-"));
  const warnings: string[] = [];

  rmSync(output, { recursive: true, force: true });
  mkdirSync(output, { recursive: true });

  try {
    const folder = resolve(source, "build/quilm", platform);
    const [{ name, version }, made] = BUILDERS[platform]({ folder, output, source, secretFolder, settings, warnings });
    const packages = made.map(({ path, kind, signed }) => {
      const bytes = readFileSync(path);

      return {
        file: basename(path),
        kind,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        signed,
      };
    });
    const app: BuiltApp = { api: 1, name, version, platform, qt: settings.qt, packages, warnings };

    writeFileSync(join(output, "build.json"), `${JSON.stringify(app, null, 2)}\n`);

    return app;
  } finally {
    rmSync(secretFolder, { recursive: true, force: true });
  }
};
