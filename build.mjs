// Builds dist/worker.js (one self-contained file) from src/ and assets/.
// Run: node build.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const b64 = f => readFileSync(f).toString("base64");
const html = readFileSync("src/index.html", "utf8");
let w = readFileSync("src/worker.js", "utf8");
const rep = (k, v) => { if (!w.includes(k)) throw new Error("missing " + k); w = w.split(k).join(v); };
rep("__HTML__", JSON.stringify(html).replace(/<\//g, "<\\/"));
rep("__MAP_B64__", b64("assets/map.jpg"));
rep("__ICON180__", b64("assets/icon-180.png"));
rep("__ICON192__", b64("assets/icon-192.png"));
rep("__ICON512__", b64("assets/icon-512.png"));
rep("__SEED__", JSON.stringify(JSON.parse(readFileSync("assets/seed.json", "utf8"))));
mkdirSync("dist", { recursive: true });
writeFileSync("dist/worker.js", w);
console.log("Built dist/worker.js (" + Math.round(w.length / 1024) + " KB)");
