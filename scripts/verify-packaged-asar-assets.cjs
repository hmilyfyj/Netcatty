const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const REQUIRED_ASAR_ASSETS = [
  "electron/preload.bundle.cjs",
  "dist/index.html",
  "dist/monaco/vs/loader.js",
];

function resolvePackagedPaths({
  targetPath = "release",
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const resolved = path.resolve(targetPath);
  if (platform === "darwin" && resolved.endsWith(".app")) {
    const contents = path.join(resolved, "Contents");
    return {
      resources: path.join(contents, "Resources"),
      executable: path.join(contents, "MacOS", "Netcatty"),
    };
  }
  if (platform === "darwin") {
    const contents = path.join(resolved, arch === "arm64" ? "mac-arm64" : "mac", "Netcatty.app", "Contents");
    return {
      resources: path.join(contents, "Resources"),
      executable: path.join(contents, "MacOS", "Netcatty"),
    };
  }
  const dir = path.join(
    resolved,
    platform === "win32"
      ? "win-unpacked"
      : arch === "arm64" ? "linux-arm64-unpacked" : "linux-unpacked",
  );
  const executable = ["Netcatty.exe", "netcatty", "Netcatty"]
    .map((name) => path.join(dir, name))
    .find((file) => fs.existsSync(file));
  return {
    resources: path.join(dir, "resources"),
    executable,
  };
}

function verifyAsarAssets(archivePath) {
  const archive = fs.realpathSync(path.resolve(archivePath));
  const files = {};
  for (const relPath of REQUIRED_ASAR_ASSETS) {
    const fullPath = path.join(archive, ...relPath.split("/"));
    assert.ok(
      fullPath.startsWith(`${archive}${path.sep}`),
      `${relPath} resolved outside the packaged archive`,
    );
    assert.ok(
      fs.existsSync(fullPath),
      `Missing required packaged asset inside app.asar: ${relPath} (if npm ignore-scripts=true is set, run "npm run prebuild" before packaging)`,
    );
    const stat = fs.statSync(fullPath);
    assert.ok(stat.isFile() && stat.size > 0, `Packaged asset is empty: ${relPath}`);
    files[relPath] = stat.size;
  }
  return {
    electron: process.versions.electron || null,
    arch: process.arch,
    files,
    result: "PASS",
  };
}

if (require.main === module) {
  if (!process.versions.electron) {
    const { resources, executable } = resolvePackagedPaths({
      targetPath: process.argv[2] || "release",
    });
    assert.ok(
      executable && fs.existsSync(executable),
      "packaged executable for the host architecture is required",
    );
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    delete env.NODE_OPTIONS;
    const child = spawnSync(executable, [__filename, path.join(resources, "app.asar")], {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      timeout: 30000,
      windowsHide: true,
    });
    if (child.stdout) process.stdout.write(child.stdout);
    if (child.error) throw child.error;
    assert.equal(child.signal, null, "packaged asset probe was terminated");
    if (child.status === 0) {
      assert.equal(JSON.parse(child.stdout).result, "PASS", "packaged asset probe did not complete");
    }
    process.exit(child.status ?? 1);
  } else {
    try {
      const report = verifyAsarAssets(process.argv[2]);
      console.log(JSON.stringify(report, null, 2));
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  }
}

module.exports = {
  REQUIRED_ASAR_ASSETS,
  resolvePackagedPaths,
  verifyAsarAssets,
};
