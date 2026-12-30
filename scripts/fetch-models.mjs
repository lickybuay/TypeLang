// Downloads the built-in dictation models into src-tauri/models (gitignored).
// Files already there with the right checksum are kept, so it is cheap to run
// before every build.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";

const COMMIT = "c2e03f26442ab2e4b9e14c3919a85eede2f86d84";
const BASE = `https://raw.githubusercontent.com/dkaraush/tinyasr/${COMMIT}/models`;
const DIR = new URL("../src-tauri/models/", import.meta.url);
// SHA-256 of the uncompressed files.
const FILES = {
  "en-es-it-pt.tzf": "93d31b5893148bc52012611ad0075fd84d1b51eee5b32bac8fca39fa1c8afdf3",
  "silero_vad.onnx": "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
  "tinylid.bin": "fd4535843d26625a3267b5ca269e145007c62188da718672930bb409653e64bc",
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

await mkdir(DIR, { recursive: true });
for (const [name, expected] of Object.entries(FILES)) {
  const path = new URL(name, DIR);
  if (existsSync(path) && sha256(await readFile(path)) === expected) continue;
  console.log(`[models] downloading ${name}`);
  const response = await fetch(`${BASE}/${name}.gz`);
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const bytes = gunzipSync(Buffer.from(await response.arrayBuffer()));
  if (sha256(bytes) !== expected) throw new Error(`${name}: checksum mismatch`);
  const partial = new URL(`${name}.partial`, DIR);
  await writeFile(partial, bytes);
  await rename(partial, path);
}
