import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

const repoRoot = resolve(import.meta.dirname, "..", "..", "..");
const checkScript = join(repoRoot, "scripts", "check_abs_paths.sh");

const resolveBash = (): string | null => {
  if (process.platform !== "win32") return "bash";
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
  ];
  const gitLookup = spawnSync("where", ["git"], { encoding: "utf8", windowsHide: true });
  if (gitLookup.status === 0) {
    for (const line of gitLookup.stdout.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (trimmed) candidates.unshift(resolve(dirname(trimmed), "..", "bin", "bash.exe"));
    }
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const fallback = spawnSync("bash", ["--version"], { encoding: "utf8", windowsHide: true });
  return fallback.status === 0 ? "bash" : null;
};

const runCheckScript = (bashPath: string, args: string[] = []) =>
  spawnSync(bashPath, [checkScript.replaceAll("\\", "/"), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
  });

test("agent instruction files use portable aeg commands and stay consistent", async () => {
  const files = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"];
  const bodies: string[] = [];

  for (const name of files) {
    const content = await readFile(join(repoRoot, name), "utf8");
    assert.doesNotMatch(content, /(^|[^A-Za-z0-9_])[A-Za-z]:[/\\]/m, `${name} must not contain drive-letter paths`);
    assert.doesNotMatch(content, /(^|[^A-Za-z0-9_.-])\/(home|Users)\//m, `${name} must not contain home absolute paths`);
    assert.match(content, /`aeg check --format agent-summary`/);
    assert.match(content, /`aeg\.cmd check --format agent-summary`/);

    const lines = content.replace(/\r\n/gu, "\n").split("\n");
    assert.equal(lines[0], `# ${name}`);
    bodies.push(lines.slice(1).join("\n"));
  }

  assert.equal(bodies[1], bodies[0], "CLAUDE.md body must match AGENTS.md");
  assert.equal(bodies[2], bodies[0], "GEMINI.md body must match AGENTS.md");
});

test("CI workflow runs scripts/check_abs_paths.sh", async () => {
  const ci = await readFile(join(repoRoot, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ci, /bash scripts\/check_abs_paths\.sh/);
});

test("scripts/check_abs_paths.sh passes on repository agent instructions and catches sample absolute paths", async (t) => {
  const bashPath = resolveBash();
  if (!bashPath) {
    t.skip("bash executable not available on this host");
    return;
  }

  const repoResult = runCheckScript(bashPath);
  assert.equal(repoResult.status, 0, repoResult.stderr || repoResult.stdout);

  const dir = await mkdtemp(join(process.env.DPI_TEST_TEMP ?? tmpdir(), "dpi-abs-path-check-"));
  try {
    const failingSamples: Array<{ name: string; content: string }> = [
      {
        name: "win-forward.md",
        content: '- Run `node "D:/三喜/Agent工具/ai-engineering-guard/bin/aeg.js" check`\n',
      },
      {
        name: "win-backslash.md",
        content: "- Open C:\\Users\\alice\\workspace\\AGENTS.md\n",
      },
      {
        name: "unix-home-start.md",
        content: "/home/alice/bin/aeg check\n",
      },
      {
        name: "unix-home-inline.md",
        content: "- Run `/home/alice/bin/aeg check`\n",
      },
      {
        name: "macos-users-start.md",
        content: "/Users/bob/bin/aeg check\n",
      },
      {
        name: "macos-users-inline.md",
        content: '- Run "/Users/bob/bin/aeg" check\n',
      },
    ];

    for (const sample of failingSamples) {
      const samplePath = join(dir, sample.name);
      await writeFile(samplePath, sample.content, "utf8");
      const result = runCheckScript(bashPath, [samplePath.replaceAll("\\", "/")]);
      assert.equal(result.status, 1, `expected failure for ${sample.name}, got ${result.status}`);
      assert.match(result.stderr, /machine-specific absolute path detected/);
    }

    const cleanPath = join(dir, "clean.md");
    await writeFile(
      cleanPath,
      [
        "# AGENTS.md",
        "- Run `aeg check --format agent-summary` or `aeg.cmd check --format agent-summary`.",
        "- Docs: https://example.com/home/guide and https://example.com/Users/docs",
        "- Relative: ./home/notes.md and apps/dpi-sdk/tests/check-abs-paths.test.ts",
        "",
      ].join("\n"),
      "utf8",
    );
    const cleanResult = runCheckScript(bashPath, [cleanPath.replaceAll("\\", "/")]);
    assert.equal(cleanResult.status, 0, cleanResult.stderr || cleanResult.stdout);

    const missingResult = runCheckScript(bashPath, [join(dir, "missing.md").replaceAll("\\", "/")]);
    assert.notEqual(missingResult.status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
