import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { lint } from "../src/lint";
import { readJson, readJsonC, writeJson } from "../src/util";

describe.each(["json", "jsonc"])("wrangler.%s", (format) => {
	let root: string;
	let config: string;
	const read = () => (format === "jsonc" ? readJsonC : readJson)(config);
	const check = () => lint({ templateDirectory: root, fix: false });
	const fix = () => lint({ templateDirectory: root, fix: true });

	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "lint-"));
		const name = "example-template";
		const dir = path.join(root, name);
		fs.mkdirSync(dir);
		config = path.join(dir, `wrangler.${format}`);
		writeJson(path.join(dir, "package.json"), {
			name,
			scripts: { dev: "wrangler dev", deploy: "wrangler deploy" },
			cloudflare: { label: "Example", products: [], categories: [] },
		});
		fs.writeFileSync(path.join(dir, "README.md"), "# Example");
		fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules\n.wrangler\n");
	});
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	test("fills missing settings for Workers and is idempotent", () => {
		writeJson(config, { main: "index.js" });
		fix();
		expect(read()).toMatchObject({
			upload_source_maps: true,
			observability: {
				enabled: true,
				logs: { enabled: true },
				traces: { enabled: true, head_sampling_rate: 0.05 },
				issues: { enabled: true },
			},
		});
		check();
		const first = fs.readFileSync(config, "utf8");
		fix();
		expect(fs.readFileSync(config, "utf8")).toBe(first);
	});

	test("flags the old preset without changing it", () => {
		writeJson(config, { main: "index.js" });
		fix();
		const old = { ...(read() as object), observability: { enabled: true } };
		writeJson(config, old);
		expect(check).toThrow("Linting failed");
		expect(read()).toEqual(old);
	});

	test("preserves custom settings when filling gaps", () => {
		const logs = { enabled: false, invocation_logs: false };
		const traces = {
			destinations: ["custom"],
			head_sampling_rate: 0,
			persist: false,
		};
		const issues = { enabled: false };
		writeJson(config, {
			main: "index.js",
			upload_source_maps: false,
			observability: { logs, traces, issues },
		});
		if (format === "jsonc") {
			const source = fs.readFileSync(config, "utf8");
			fs.writeFileSync(
				config,
				source.replace('"traces"', '// Custom destination\n"traces"'),
			);
		}
		fix();
		check();
		expect(read()).toMatchObject({
			upload_source_maps: false,
			observability: {
				enabled: true,
				logs,
				traces: { ...traces, enabled: true },
				issues,
			},
		});
		if (format === "jsonc") {
			expect(fs.readFileSync(config, "utf8")).toContain(
				"// Custom destination",
			);
		}
	});

	test("doesn't override explicit sampling or disabled signals", () => {
		for (const observability of [
			{ enabled: false },
			{ enabled: true, traces: { enabled: false } },
			{ enabled: true, head_sampling_rate: 0 },
		]) {
			writeJson(config, { main: "index.js", observability });
			fix();
			check();
			expect(read()).toMatchObject({ observability });
			expect(read()).not.toHaveProperty(
				"observability.traces.head_sampling_rate",
			);
			if (!observability.enabled) {
				expect(read()).toHaveProperty("observability", { enabled: false });
			}
		}
	});

	test("skips assets-only templates", () => {
		writeJson(config, { assets: { directory: "public" } });
		fix();
		check();
		expect(read()).not.toHaveProperty("observability");
		expect(read()).not.toHaveProperty("upload_source_maps");
	});
});
