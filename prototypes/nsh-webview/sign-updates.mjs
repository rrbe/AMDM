import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageHost, nshEnv } from "./host.mjs";
import { target } from "./platform.mjs";

// CI signs one native archive with a disposable key. A release must include
// all three platforms in one manifest, signed on the publishing runner.
const test = process.argv.includes("--test");
const dir = test ? "dist/nsh" : "artifacts";
const stage = await mkdtemp(join(tmpdir(), "amdm-update-"));
try {
  const config = await stageHost(stage);
  assert.ok(config.updater?.publicKey, "Missing NSH_UPDATE_PUBLIC_KEY");
  const tag = "v" + config.version;
  const base =
    "https://github.com/" + config.updater.github + "/releases/download/" + tag;
  const targets = { macos: "aarch64", windows: "x86_64", linux: "x86_64" };
  const platforms = (test ? [target] : Object.keys(targets)).map(
    (os) => os + "-" + targets[os],
  );
  const files = await readdir(dir);
  const archives = platforms.map((platform) => {
    const ext = platform.startsWith("windows-") ? ".zip" : ".tar.gz";
    const matches = files.filter((name) =>
      name.endsWith("-" + config.version + "-" + platform + ext),
    );
    assert.equal(matches.length, 1, "Expected one NSH archive for " + platform);
    return join(dir, matches[0]);
  });
  const key = test
    ? join(process.env.RUNNER_TEMP, "test-update.secret")
    : join(stage, "update.secret");
  if (!test) {
    assert.equal(process.env.GITHUB_REF_NAME, tag);
    assert.ok(
      process.env.NSH_UPDATE_PRIVATE_KEY,
      "Missing NSH_UPDATE_PRIVATE_KEY",
    );
    await writeFile(key, process.env.NSH_UPDATE_PRIVATE_KEY.trim(), {
      mode: 0o600,
    });
  }
  const { NSH_UPDATE_PRIVATE_KEY, ...env } = nshEnv;
  execFileSync(
    "nsh",
    [
      "update-manifest",
      "--entry",
      stage,
      "--key",
      key,
      "--base-url",
      base,
      "--out",
      dir,
      ...(test ? [] : ["--notes", "release-notes/release-notes.md"]),
      ...archives,
    ],
    { stdio: "inherit", env },
  );
  const manifest = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest.platforms).sort(), platforms.sort());
  assert.equal(manifest.version, config.version);
  assert.equal(manifest.id, config.id);
  assert.ok((await readFile(join(dir, "latest.json.sig"), "utf8")).trim());
} finally {
  await rm(stage, { recursive: true, force: true });
}
