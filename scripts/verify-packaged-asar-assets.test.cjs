const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  REQUIRED_ASAR_ASSETS,
  resolvePackagedPaths,
  verifyAsarAssets,
} = require("./verify-packaged-asar-assets.cjs");

function writeAsset(rootDir, relPath, content) {
  const fullPath = path.join(rootDir, ...relPath.split("/"));
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
}

test("verifyAsarAssets passes when preload bundle, index.html, and Monaco loader are present and non-empty", (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-asar-assets-pass-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  writeAsset(tempDir, "electron/preload.bundle.cjs", "module.exports = {};\n");
  writeAsset(tempDir, "dist/index.html", "<!doctype html><div id='root'></div>\n");
  writeAsset(tempDir, "dist/monaco/vs/loader.js", "define({});\n");

  const report = verifyAsarAssets(tempDir);
  assert.equal(report.result, "PASS");
  for (const relPath of REQUIRED_ASAR_ASSETS) {
    assert.ok(report.files[relPath] > 0, `expected non-zero size for ${relPath}`);
  }
});

test("verifyAsarAssets fails when preload.bundle.cjs is missing (ignore-scripts=true regression)", (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-asar-assets-missing-preload-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  writeAsset(tempDir, "dist/index.html", "<!doctype html>\n");
  writeAsset(tempDir, "dist/monaco/vs/loader.js", "define({});\n");

  assert.throws(
    () => verifyAsarAssets(tempDir),
    /Missing required packaged asset inside app\.asar: electron\/preload\.bundle\.cjs/,
  );
});

test("verifyAsarAssets fails when Monaco loader is missing or empty", (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "netcatty-asar-assets-missing-monaco-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  writeAsset(tempDir, "electron/preload.bundle.cjs", "module.exports = {};\n");
  writeAsset(tempDir, "dist/index.html", "<!doctype html>\n");
  writeAsset(tempDir, "dist/monaco/vs/loader.js", "");

  assert.throws(
    () => verifyAsarAssets(tempDir),
    /Packaged asset is empty: dist\/monaco\/vs\/loader\.js/,
  );
});

test("resolvePackagedPaths supports both release dir and direct macOS .app bundle path", () => {
  const fromRelease = resolvePackagedPaths({
    targetPath: "/tmp/release",
    platform: "darwin",
    arch: "arm64",
  });
  assert.equal(
    fromRelease.executable,
    path.join(path.resolve("/tmp/release"), "mac-arm64", "Netcatty.app", "Contents", "MacOS", "Netcatty"),
  );
  assert.equal(
    fromRelease.resources,
    path.join(path.resolve("/tmp/release"), "mac-arm64", "Netcatty.app", "Contents", "Resources"),
  );

  const fromApp = resolvePackagedPaths({
    targetPath: "/Applications/Netcatty.app",
    platform: "darwin",
    arch: "arm64",
  });
  assert.equal(
    fromApp.executable,
    path.join(path.resolve("/Applications/Netcatty.app"), "Contents", "MacOS", "Netcatty"),
  );
  assert.equal(
    fromApp.resources,
    path.join(path.resolve("/Applications/Netcatty.app"), "Contents", "Resources"),
  );
});
