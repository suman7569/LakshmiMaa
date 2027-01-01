import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const distDir = resolve("dist");
const manifestPath = resolve(distDir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

const fileFields = new Set([
  "service_worker",
  "default_popup",
  "options_page",
  "default_path",
  "devtools_page",
  "page",
  "path",
]);
const fileContainers = new Set([
  "icons",
  "default_icon",
  "resources",
  "js",
  "css",
  "pages",
  "chrome_url_overrides",
]);
const files = new Set();

function collect(value, key = "") {
  if (fileContainers.has(key)) {
    collectContainer(value);
    return;
  }
  if (typeof value === "string") {
    if (fileFields.has(key)) {
      files.add(value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collect(item, key);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [childKey, childValue] of Object.entries(value)) {
      collect(childValue, childKey);
    }
  }
}

function collectContainer(value) {
  if (typeof value === "string") {
    files.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectContainer(item);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const childValue of Object.values(value)) {
      collectContainer(childValue);
    }
  }
}

collect(manifest);

for (const file of files) {
  if (!existsSync(resolve(distDir, file))) {
    console.error(`Missing manifest file: ${file}`);
    process.exitCode = 1;
  }
}

if (!process.exitCode) {
  console.log(`Validated ${files.size} manifest files.`);
}
