#!/usr/bin/env bun
/**
 * Benchmark runner: compares Lua interpreter vs LuaOT compiled binaries.
 * Usage: bun benchmarks/run_benchmarks.ts
 */

import { execSync } from "child_process";
import { compile } from "../src/compiler";
import fs from "fs";
import path from "path";

const BENCHMARKS_DIR = path.join(import.meta.dirname);
const TMP_DIR = path.join(BENCHMARKS_DIR, ".tmp_bench");

interface BenchResult {
	name: string;
	luaTimeMs: number;
	aotTimeMs: number;
	speedup: string;
	luaOutput: string;
	aotOutput: string;
	match: boolean;
}

function timeExec(cmd: string): { ms: number; output: string } {
	const start = performance.now();
	const output = execSync(cmd, { encoding: "utf-8" }).trim();
	const ms = performance.now() - start;
	return { ms, output };
}

function runBenchmark(luaFile: string): BenchResult {
	const name = path.basename(luaFile, ".lua");
	const code = fs.readFileSync(luaFile, "utf-8");
	const binPath = path.join(TMP_DIR, name);

	// Compile with LuaOT
	compile(code, {
		outputFile: binPath,
		optLevel: "3",
		emitAssembly: false,
		emitIR: false,
		emitObj: false,
		verbose: false,
	});

	// Warm-up run (ignore results)
	try {
		execSync(`luajit ${luaFile}`, { encoding: "utf-8" });
	} catch {}
	try {
		execSync(binPath, { encoding: "utf-8" });
	} catch {}

	// Timed runs
	const RUNS = 5;
	let luaTotalMs = 0;
	let aotTotalMs = 0;
	let luaOutput = "";
	let aotOutput = "";

	for (let i = 0; i < RUNS; i++) {
		const lua = timeExec(`lua ${luaFile}`);
		const aot = timeExec(binPath);
		luaTotalMs += lua.ms;
		aotTotalMs += aot.ms;
		luaOutput = lua.output;
		aotOutput = aot.output;
	}

	const luaTimeMs = luaTotalMs / RUNS;
	const aotTimeMs = aotTotalMs / RUNS;
	const speedup = (luaTimeMs / aotTimeMs).toFixed(2) + "x";

	return {
		name,
		luaTimeMs: Math.round(luaTimeMs * 100) / 100,
		aotTimeMs: Math.round(aotTimeMs * 100) / 100,
		speedup,
		luaOutput,
		aotOutput,
		match:
			luaOutput.includes(aotOutput.replace(/\.000000/g, "")) ||
			aotOutput.includes(luaOutput) ||
			// Handle floating point format differences
			parseFloat(luaOutput) === parseFloat(aotOutput),
	};
}

// ── Main ──

fs.mkdirSync(TMP_DIR, { recursive: true });

const benchFiles = fs
	.readdirSync(BENCHMARKS_DIR)
	.filter((f) => f.endsWith(".lua"))
	.map((f) => path.join(BENCHMARKS_DIR, f));

console.log("╔═══════════════════════════════════════════════════════════════╗");
console.log("║              LuaOT Benchmark Suite                           ║");
console.log("╠═══════════════════════════════════════════════════════════════╣");

const results: BenchResult[] = [];

for (const file of benchFiles) {
	try {
		const result = runBenchmark(file);
		results.push(result);
		console.log(
			`║  ${result.name.padEnd(18)} Lua: ${String(result.luaTimeMs).padStart(8)}ms  AOT: ${String(result.aotTimeMs).padStart(8)}ms  ${result.speedup.padStart(6)}  ${result.match ? "✅" : "⚠️"}  ║`,
		);
	} catch (e: any) {
		console.log(`║  ${path.basename(file, ".lua").padEnd(18)} ❌ FAILED: ${e.message.slice(0, 40).padEnd(40)}  ║`);
	}
}

console.log("╚═══════════════════════════════════════════════════════════════╝");

// Cleanup
fs.rmSync(TMP_DIR, { recursive: true, force: true });
