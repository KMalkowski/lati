// Bundle the production build for local use. Never close or overwrite an installed app here.
import { execFileSync } from "node:child_process";
import { readdirSync, cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

if (process.platform !== "darwin") throw new Error("Build the app on macOS.");
const root = path.resolve(import.meta.dirname, "..");
const release = path.join(root, "release");
mkdirSync(release, { recursive: true });
const staging = mkdtempSync(path.join(release, "local-"));
const contents = path.join(staging, "Lati.app", "Contents");
const resources = path.join(contents, "Resources");
const app = path.join(resources, "app");
const dist = path.join(app, "desktop/dist");
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: "inherit" });
run("ditto", path.join(root, "node_modules/electron/dist/Electron.app/Contents"), contents);
const plist = path.join(contents, "Info.plist");
for (const [key, value] of Object.entries({
  CFBundleDisplayName: "Lati", CFBundleName: "Lati", CFBundleExecutable: "Lati",
  CFBundleIdentifier: "app.lati.desktop", LSApplicationCategoryType: "public.app-category.education",
  CFBundleShortVersionString: "0.1.0", CFBundleVersion: "1",
})) run("plutil", "-replace", key, "-string", value, plist);
run("plutil", "-remove", "ElectronAsarIntegrity", plist);
renameSync(path.join(contents, "MacOS/Electron"), path.join(contents, "MacOS/Lati"));
rmSync(path.join(resources, "default_app.asar"));
mkdirSync(dist, { recursive: true });
writeFileSync(path.join(app, "package.json"), JSON.stringify({ name: "lati", productName: "Lati", version: "0.1.0", main: "desktop/dist/main.mjs" }));
for (const file of ["main.mjs", "preload.cjs", "read-material", "keychain-status"]) cpSync(path.join(root, "dist", file), path.join(dist, file));
cpSync(path.join(root, "../web/dist"), path.join(app, "web/dist"), { recursive: true });
// The SDK is already bundled upstream. Lati selects the learner's installed Claude binary.
const sdk = "@anthropic-ai/claude-agent-sdk";
cpSync(path.join(root, "node_modules", sdk), path.join(app, "node_modules", sdk), { recursive: true, dereference: true });
const icons = path.join(staging, "Lati.iconset");
mkdirSync(icons);
run("swift", path.join(root, "scripts/icon.swift"), icons);
run("iconutil", "-c", "icns", icons, "-o", path.join(resources, "electron.icns"));
const bundle = path.dirname(contents);
// Do not silently switch to ad-hoc signing: the Keychain trusts the app across updates.
const identities = execFileSync("security", ["find-identity", "-v", "-p", "codesigning"], { encoding: "utf8" });
const available = [...identities.matchAll(/([A-F0-9]{40}) "((?:Apple Development|Developer ID Application): .+)"/g)];
const selected = process.env.LATI_SIGN_IDENTITY;
const matches = selected ? available.filter(([, hash, name]) => hash === selected || name === selected) : available;
if (matches.length !== 1) throw new Error("Set LATI_SIGN_IDENTITY to a valid Apple Development or Developer ID Application certificate name or SHA-1.");
const identity = matches[0][1];
for (const helper of ["read-material", "keychain-status"]) run("codesign", "--force", "--sign", identity, path.join(dist, helper));
// Sign from the inside out. --deep alone misses Electron's linker-signed libraries.
const frameworks = path.join(contents, "Frameworks");
const sign = (file) => run("codesign", "--force", "--sign", identity, file);
const electron = path.join(frameworks, "Electron Framework.framework/Versions/A");
for (const dir of ["Libraries", "Helpers"]) {
  const parent = path.join(electron, dir);
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (entry.isFile() && (dir === "Helpers" || entry.name.endsWith(".dylib"))) sign(path.join(parent, entry.name));
  }
}
sign(path.join(frameworks, "Squirrel.framework/Versions/A/Resources/ShipIt"));
for (const name of readdirSync(frameworks)) {
  if (name.endsWith(".framework") || name.endsWith(".app")) sign(path.join(frameworks, name));
}
sign(bundle);
run("codesign", "--verify", "--deep", "--strict", bundle);
console.log(bundle);
