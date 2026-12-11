import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const scriptPath = resolve(process.cwd(), "../../scripts/configure-antigravity-plugin.mjs");
const PLUGIN_NAME = "durable-pi-orchestration";

const providerConfigDir = (t3UserDataDir: string, instanceId = "antigravity") => {
  const hash = createHash("sha256").update(instanceId, "utf8").digest("hex");
  return join(t3UserDataDir, "providers", "antigravity", hash, "config");
};

const runCli = (args: string[]) => {
  const res = spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: "utf8",
    windowsHide: true,
  });
  return res;
};

test("configure-antigravity-plugin skips missing provider config unless --create-if-missing is set", async () => {
  const root = await mkdtemp(join(process.env.DPI_TEST_TEMP ?? tmpdir(), "dpi-agy-plugin-skip-"));
  try {
    const t3UserData = join(root, "userdata");
    const runtimeRoot = join(root, "runtime");
    await mkdir(runtimeRoot, { recursive: true });

    const skipped = runCli(["--t3-userdata", t3UserData, "--runtime-root", runtimeRoot]);
    assert.equal(skipped.status, 0, skipped.stderr);
    const parsed = JSON.parse(skipped.stdout) as { status: string; reason: string; configDir: string };
    assert.equal(parsed.status, "skipped");
    assert.equal(parsed.reason, "provider_config_missing");
    assert.equal(existsSync(parsed.configDir), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("configure-antigravity-plugin supports dry-run, fail-closed MCP checks, atomic install, idempotency, and removal", async () => {
  const root = await mkdtemp(join(process.env.DPI_TEST_TEMP ?? tmpdir(), "dpi-agy-plugin-"));
  try {
    const t3UserData = join(root, "userdata");
    const runtimeRoot = join(root, "runtime");
    const bundlePath = join(runtimeRoot, "apps", "dpi-playground", "dist", "mcp", "main.mjs");
    const configDir = providerConfigDir(t3UserData);
    const pluginDir = join(configDir, "plugins", PLUGIN_NAME);
    const siblingPluginDir = join(configDir, "plugins", "other-plugin");
    const configJsonPath = join(configDir, "config.json");
    const originalConfigJson = '{\n  "plugins": { "other-plugin": { "enabled": true } }\n}\n';

    await mkdir(join(runtimeRoot, "apps", "dpi-playground", "dist", "mcp"), { recursive: true });
    await mkdir(siblingPluginDir, { recursive: true });
    await writeFile(join(siblingPluginDir, "plugin.json"), '{"name":"other-plugin"}\n', "utf8");
    await writeFile(configJsonPath, originalConfigJson, "utf8");
    await writeFile(
      bundlePath,
      'const mode = process.env.DPI_MCP_TOOL_PROFILE === "cross-device"; console.log(mode);\n',
      "utf8",
    );

    // 1. Dry-run makes zero filesystem mutations.
    const dryRun = runCli([
      "--t3-userdata",
      t3UserData,
      "--runtime-root",
      runtimeRoot,
      "--node-command",
      "/custom/node",
      "--dry-run",
    ]);
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const drySummary = JSON.parse(dryRun.stdout) as {
      status: string;
      mcpEnabled: boolean;
      bundleSupported: boolean;
      files: { manifest: string; rules: string; mcpConfig: string };
    };
    assert.equal(drySummary.status, "dry_run");
    assert.equal(drySummary.bundleSupported, true);
    assert.equal(drySummary.mcpEnabled, true);
    assert.deepEqual(drySummary.files, { manifest: "write", rules: "write", mcpConfig: "write" });
    assert.equal(existsSync(pluginDir), false);

    // 2. Full install writes plugin.json, rules/AGENTS.md, and mcp_config.json without touching config.json.
    const install = runCli([
      "--t3-userdata",
      t3UserData,
      "--runtime-root",
      runtimeRoot,
      "--node-command",
      "/custom/node",
    ]);
    assert.equal(install.status, 0, install.stderr);
    const installSummary = JSON.parse(install.stdout) as { status: string; changed: boolean; mcpEnabled: boolean };
    assert.equal(installSummary.status, "updated");
    assert.equal(installSummary.changed, true);
    assert.equal(installSummary.mcpEnabled, true);

    const manifest = JSON.parse(await readFile(join(pluginDir, "plugin.json"), "utf8")) as Record<string, unknown>;
    assert.equal(manifest.name, PLUGIN_NAME);
    assert.equal(manifest.version, "0.1.2");
    assert.equal("disabled" in manifest, false);

    const rules = await readFile(join(pluginDir, "rules", "AGENTS.md"), "utf8");
    assert.match(rules, /prefer T3 `delegate_task`/);
    assert.match(rules, /overrides the default preference/i);
    assert.match(rules, /invoke_subagent/);
    assert.match(rules, /Model: "inherit"/);
    assert.match(rules, /delegate_task/);
    assert.match(rules, /durable-data/);
    assert.match(rules, /bind_durable_data_folder/);
    assert.match(rules, /remote_write_file/);
    assert.match(rules, /Session-Scoped Secret Reuse/);
    assert.match(rules, /request_secret/);
    assert.match(rules, /reuse that exact secret file path/i);

    const mcpConfig = JSON.parse(await readFile(join(pluginDir, "mcp_config.json"), "utf8")) as {
      mcpServers: {
        "durable-cross-device": { command: string; args: string[]; env: Record<string, string> };
      };
    };
    assert.equal(mcpConfig.mcpServers["durable-cross-device"].command, "/custom/node");
    assert.deepEqual(mcpConfig.mcpServers["durable-cross-device"].args, [bundlePath]);
    assert.equal(mcpConfig.mcpServers["durable-cross-device"].env.DPI_MCP_TOOL_PROFILE, "cross-device");
    assert.equal(await readFile(configJsonPath, "utf8"), originalConfigJson);

    // 3. Re-running is idempotent.
    const rerun = runCli([
      "--t3-userdata",
      t3UserData,
      "--runtime-root",
      runtimeRoot,
      "--node-command",
      "/custom/node",
    ]);
    assert.equal(rerun.status, 0, rerun.stderr);
    const rerunSummary = JSON.parse(rerun.stdout) as { status: string; changed: boolean };
    assert.equal(rerunSummary.status, "unchanged");
    assert.equal(rerunSummary.changed, false);

    // 4. Outdated bundle fails closed: --include-mcp always errors, --include-mcp auto strips stale mcp_config.json.
    await writeFile(bundlePath, 'console.log("legacy-bundle-without-profile");\n', "utf8");
    const alwaysFail = runCli([
      "--t3-userdata",
      t3UserData,
      "--runtime-root",
      runtimeRoot,
      "--include-mcp",
      "always",
    ]);
    assert.notEqual(alwaysFail.status, 0);
    assert.equal(existsSync(join(pluginDir, "mcp_config.json")), true);

    const autoDowngrade = runCli([
      "--t3-userdata",
      t3UserData,
      "--runtime-root",
      runtimeRoot,
      "--include-mcp",
      "auto",
    ]);
    assert.equal(autoDowngrade.status, 0, autoDowngrade.stderr);
    const downgradeSummary = JSON.parse(autoDowngrade.stdout) as {
      mcpEnabled: boolean;
      bundleSupported: boolean;
      files: { mcpConfig: string };
    };
    assert.equal(downgradeSummary.bundleSupported, false);
    assert.equal(downgradeSummary.mcpEnabled, false);
    assert.equal(downgradeSummary.files.mcpConfig, "remove");
    assert.equal(existsSync(join(pluginDir, "mcp_config.json")), false);
    assert.equal(existsSync(join(pluginDir, "rules", "AGENTS.md")), true);

    // 5. Dry-run removal leaves plugin intact; real removal deletes only durable-pi-orchestration.
    const dryRemove = runCli(["--t3-userdata", t3UserData, "--remove", "--dry-run"]);
    assert.equal(dryRemove.status, 0, dryRemove.stderr);
    assert.equal(JSON.parse(dryRemove.stdout).status, "planned_remove");
    assert.equal(existsSync(pluginDir), true);

    const realRemove = runCli(["--t3-userdata", t3UserData, "--remove"]);
    assert.equal(realRemove.status, 0, realRemove.stderr);
    assert.equal(JSON.parse(realRemove.stdout).status, "removed");
    assert.equal(existsSync(pluginDir), false);
    assert.equal(existsSync(join(siblingPluginDir, "plugin.json")), true);
    assert.equal(await readFile(configJsonPath, "utf8"), originalConfigJson);

    // 6. Symlink target is refused.
    const symlinkTarget = join(root, "outside");
    await mkdir(symlinkTarget, { recursive: true });
    let symlinkCreated = false;
    try {
      await symlink(symlinkTarget, pluginDir, process.platform === "win32" ? "junction" : "dir");
      symlinkCreated = true;
    } catch {
      // Ignore if environment restricts creating directory symlinks/junctions.
    }
    if (symlinkCreated) {
      const symlinkAttempt = runCli(["--t3-userdata", t3UserData, "--runtime-root", runtimeRoot]);
      assert.notEqual(symlinkAttempt.status, 0);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("configure-antigravity-plugin runs when invoked through a symlinked release directory", async () => {
  const root = await mkdtemp(join(process.env.DPI_TEST_TEMP ?? tmpdir(), "dpi-agy-plugin-link-"));
  try {
    const t3UserData = join(root, "userdata");
    const runtimeRoot = join(root, "runtime");
    const configDir = providerConfigDir(t3UserData);
    await mkdir(configDir, { recursive: true });
    await mkdir(join(runtimeRoot, "apps", "dpi-playground", "dist", "mcp"), { recursive: true });
    await writeFile(
      join(runtimeRoot, "apps", "dpi-playground", "dist", "mcp", "main.mjs"),
      'const mode = process.env.DPI_MCP_TOOL_PROFILE === "cross-device"; console.log(mode);\n',
      "utf8",
    );

    const currentLink = join(root, "current");
    const repoRoot = resolve(process.cwd(), "../..");
    let linkCreated = false;
    try {
      await symlink(repoRoot, currentLink, process.platform === "win32" ? "junction" : "dir");
      linkCreated = true;
    } catch {
      // Ignore if environment restricts creating directory symlinks/junctions.
    }
    if (!linkCreated) return;

    const invokedViaSymlink = join(currentLink, "scripts", "configure-antigravity-plugin.mjs");
    const res = spawnSync(
      process.execPath,
      [invokedViaSymlink, "--t3-userdata", t3UserData, "--runtime-root", runtimeRoot, "--dry-run"],
      { encoding: "utf8", windowsHide: true },
    );
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.trim().length > 0, "Expected non-empty JSON output when invoked via symlink");
    const parsed = JSON.parse(res.stdout) as { status: string; bundleSupported: boolean; mcpEnabled: boolean };
    assert.equal(parsed.status, "dry_run");
    assert.equal(parsed.bundleSupported, true);
    assert.equal(parsed.mcpEnabled, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
