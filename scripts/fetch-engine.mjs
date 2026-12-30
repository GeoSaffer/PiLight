// Puts Microsoft's ONNX Runtime in src-tauri/engine for the Windows and Linux builds (src-tauri/src/finder.rs). From Microsoft's
// own release on GitHub, and only if it's exactly the file named here. A Mac needs none. Usage: npm run engine
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const V = "1.32.0";
const FILES = {
  "win32-x64": [`onnxruntime-win-x64-${V}.zip`, "aaa1d04fcf86bd31e84b90bc0cbde80e632bd0720dcc5d8ba05c4fe45c09d127", "onnxruntime.dll", "onnxruntime.dll"],
  "linux-x64": [`onnxruntime-linux-x64-${V}.tgz`, "bb169b7e374731730d2ae406fb39de7be4b315f413a9132efe896261c31bb503", `libonnxruntime.so.${V}`, "libonnxruntime.so"],
  "linux-arm64": [`onnxruntime-linux-aarch64-${V}.tgz`, "81a46251dd90da4122f4b9ceb4433f836fbc79ee1eddffca7c09033af81a1939", `libonnxruntime.so.${V}`, "libonnxruntime.so"],
};
const to = fileURLToPath(new URL("../src-tauri/engine/", import.meta.url)), own = FILES[`${process.platform}-${process.arch}`];
if (!own) {
  console.log(`No engine needed or available for ${process.platform} ${process.arch}.`);
  process.exit(0);
}
const [name, sha, lib, as] = own, stamp = join(to, "version.txt");
if (existsSync(join(to, as)) && existsSync(stamp) && readFileSync(stamp, "utf8") === name) process.exit(0);

const res = await fetch(`https://github.com/microsoft/onnxruntime/releases/download/v${V}/${name}`);
if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${name}`);
const bytes = Buffer.from(await res.arrayBuffer());
if (createHash("sha256").update(bytes).digest("hex") !== sha) throw new Error(`${name} isn't the file it should be`);
const tmp = mkdtempSync(join(tmpdir(), "pilight-engine-"));
try {
  writeFileSync(join(tmp, name), bytes);
  // Windows' own tar opens a .zip too; another one (Git's) may be first on the path
  const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  execFileSync(tar, ["-xf", name], { cwd: tmp });
  const dir = join(tmp, name.replace(/\.(zip|tgz)$/, ""));
  copyFileSync(join(dir, "lib", lib), join(to, as));
  copyFileSync(join(dir, "LICENSE"), join(to, "LICENSE.txt"));
  copyFileSync(join(dir, "ThirdPartyNotices.txt"), join(to, "ThirdPartyNotices.txt"));
  writeFileSync(stamp, name);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`${as} from ${name}`);
