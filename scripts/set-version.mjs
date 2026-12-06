// 改版本号只用一条命令：pnpm version:set 0.2.0
// 唯一来源是 package.json；本脚本把它同步到 src-tauri/Cargo.toml。
// tauri.conf.json 的 version 直接指向 ../package.json，安装包、APK、前端显示都跟着走。
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const next = process.argv[2];

if (!next || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(next)) {
  console.error("用法：pnpm version:set 0.2.0");
  process.exit(1);
}

// package.json
const pkgPath = resolve(root, "package.json");
const pkgText = readFileSync(pkgPath, "utf-8");
const pkg = JSON.parse(pkgText);
const prev = pkg.version ?? "(none)";
pkg.version = next;
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf-8");

// src-tauri/Cargo.toml（只改 [package] 段里的那一行 version）
const cargoPath = resolve(root, "src-tauri", "Cargo.toml");
const cargoText = readFileSync(cargoPath, "utf-8");
const sectionStart = cargoText.indexOf("[package]");
if (sectionStart === -1) {
  console.error("src-tauri/Cargo.toml 里找不到 [package] 段");
  process.exit(1);
}
const nextSection = cargoText.indexOf("\n[", sectionStart + 1);
const head = cargoText.slice(0, sectionStart);
const body = cargoText.slice(sectionStart, nextSection === -1 ? undefined : nextSection);
const tail = nextSection === -1 ? "" : cargoText.slice(nextSection);

if (!/^version\s*=\s*".*"$/m.test(body)) {
  console.error("src-tauri/Cargo.toml 的 [package] 段里找不到 version");
  process.exit(1);
}
writeFileSync(cargoPath, head + body.replace(/^version\s*=\s*".*"$/m, `version = "${next}"`) + tail, "utf-8");

console.log(`${prev} -> ${next}`);
console.log("已同步：package.json、src-tauri/Cargo.toml");
console.log("tauri.conf.json 指向 package.json，无需改动；Cargo.lock 会在下次 cargo 构建时自动更新。");