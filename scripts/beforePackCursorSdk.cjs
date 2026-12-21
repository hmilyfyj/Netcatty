const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  buildWindowsHelloHelper,
  normalizeWindowsHelperArch,
} = require("./build-windows-hello-helper.cjs");

const CURSOR_PLATFORM_PACKAGES = {
  darwin: ["@cursor/sdk-darwin-arm64", "@cursor/sdk-darwin-x64"],
  linux: ["@cursor/sdk-linux-arm64", "@cursor/sdk-linux-x64"],
  win32: ["@cursor/sdk-win32-x64"],
};

const REQUIRED_PREBUILD_ARTIFACTS = [
  "electron/preload.bundle.cjs",
  "dist/monaco/vs/loader.js",
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function getCursorSdkVersion(projectDir) {
  const sdkPackagePath = path.join(projectDir, "node_modules", "@cursor", "sdk", "package.json");
  if (fs.existsSync(sdkPackagePath)) {
    return readJson(sdkPackagePath).version;
  }

  const lockPath = path.join(projectDir, "package-lock.json");
  if (fs.existsSync(lockPath)) {
    const lock = readJson(lockPath);
    const lockedVersion = lock.packages?.["node_modules/@cursor/sdk"]?.version;
    if (lockedVersion) return lockedVersion;
  }

  const packageJson = readJson(path.join(projectDir, "package.json"));
  const spec = packageJson.optionalDependencies?.["@cursor/sdk"];
  return typeof spec === "string" ? spec.replace(/^[^\d]*/, "") : null;
}

function npmExecutable() {
  return process.platform === "win32" ? "npm.cmd" : "npm";
}

function ensureCursorSdkPlatformPackages({
  projectDir,
  platform,
  run = execFileSync,
  logger = console,
}) {
  const packages = CURSOR_PLATFORM_PACKAGES[platform] || [];
  if (packages.length === 0) return [];

  const version = getCursorSdkVersion(projectDir);
  if (!version) {
    logger.warn("[beforePackCursorSdk] Cursor SDK version not found; skipping platform package install.");
    return [];
  }

  const missingPackages = packages.filter((packageName) => (
    !fs.existsSync(path.join(projectDir, "node_modules", ...packageName.split("/"), "package.json"))
  ));
  if (missingPackages.length === 0) return [];

  const packageSpecs = missingPackages.map((packageName) => `${packageName}@${version}`);
  logger.log(`[beforePackCursorSdk] Installing Cursor SDK platform packages: ${packageSpecs.join(", ")}`);
  run(npmExecutable(), ["install", "--no-save", "--force", "--ignore-scripts", ...packageSpecs], {
    cwd: projectDir,
    stdio: "inherit",
  });

  return missingPackages;
}

function assertPrebuildArtifacts({ projectDir }) {
  const missing = [];
  for (const relPath of REQUIRED_PREBUILD_ARTIFACTS) {
    const fullPath = path.join(projectDir, ...relPath.split("/"));
    let stat = null;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile() || stat.size === 0) {
      missing.push(relPath);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `[beforePack] Missing required prebuild artifact(s): ${missing.join(", ")}. ` +
      `If npm ignore-scripts=true is configured, run "npm run prebuild" before packaging.`,
    );
  }
}

function beforePackCursorSdk(context = {}) {
  const projectDir = context.appDir || process.cwd();
  const verifyPrebuild = context.assertPrebuildArtifacts || assertPrebuildArtifacts;
  verifyPrebuild({ projectDir });
  const platform = context.electronPlatformName || process.platform;
  const hostPlatform = context.hostPlatform || process.platform;
  const arch = normalizeWindowsHelperArch(context.arch || process.env.npm_config_arch || process.arch);
  const ensureCursor = context.ensureCursorSdkPlatformPackages || ensureCursorSdkPlatformPackages;
  ensureCursor({ projectDir, platform });
  const buildHelper = context.buildWindowsHelloHelper || buildWindowsHelloHelper;
  if (platform === "win32") {
    if (hostPlatform !== "win32" || process.env.NETCATTY_SKIP_WINDOWS_HELLO_HELPER === "1") {
      console.warn("[windowsHelloHelper] Skipped for cross-platform packaging");
      return;
    }
    const result = buildHelper({ projectDir, platform, arch });
    if (result?.skipped) {
      throw new Error(`Windows Hello helper was not built: ${result.reason || "unknown"}`);
    }
  }
}

module.exports = beforePackCursorSdk;
module.exports.default = beforePackCursorSdk;
module.exports.beforePackCursorSdk = beforePackCursorSdk;
module.exports.assertPrebuildArtifacts = assertPrebuildArtifacts;
module.exports.ensureCursorSdkPlatformPackages = ensureCursorSdkPlatformPackages;
module.exports.CURSOR_PLATFORM_PACKAGES = CURSOR_PLATFORM_PACKAGES;
module.exports.REQUIRED_PREBUILD_ARTIFACTS = REQUIRED_PREBUILD_ARTIFACTS;
