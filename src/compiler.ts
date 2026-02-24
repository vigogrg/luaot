import { parseLua } from "./parser";
import { LLVMCodeGen } from "./codegen";
import llvm from "llvm-bindings";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const RUNTIME_DIR = path.join(import.meta.dirname, "..", "runtime");
const RUNTIME_C = path.join(RUNTIME_DIR, "runtime.c");

export interface CompileOptions {
	outputFile: string;
	target?: string;
	optLevel: string;
	emitAssembly: boolean;
	emitIR: boolean;
	emitObj: boolean;
	verbose: boolean;
}

function log(options: CompileOptions, ...args: unknown[]) {
	if (options.verbose) {
		console.log("\x1b[90m[luaot]\x1b[0m", ...args);
	}
}

function run(cmd: string, options: CompileOptions) {
	log(options, `$ ${cmd}`);
	const start = performance.now();
	execSync(cmd, { stdio: options.verbose ? "inherit" : "pipe" });
	const elapsed = (performance.now() - start).toFixed(1);
	log(options, `  done in ${elapsed}ms`);
}

export function compile(inputCode: string, options: CompileOptions) {
	const startTotal = performance.now();

	// --- Parse & codegen ---
	log(options, "Parsing Lua source...");
	const ast = parseLua(inputCode);

	log(options, "Generating LLVM IR...");
	const codeGen = new LLVMCodeGen("luaot_module");
	codeGen.generate(ast);

	if (llvm.verifyModule(codeGen.module)) {
		console.error("LLVM Module verification failed");
		const ir = codeGen.module.print();
		console.error(ir);
		process.exit(1);
	}

	// --- Write IR ---
	const irPath = options.outputFile + ".ll";

	try {
		const ir = codeGen.module.print();
		fs.writeFileSync(irPath, ir);
		log(options, `Wrote IR → ${irPath}`);
	} catch {
		console.error("Could not write IR file");
		process.exit(1);
	}

	// --- Build flags ---
	const flags: string[] = [];
	flags.push(`-O${options.optLevel}`);
	flags.push("-Wno-override-module");
	flags.push("-flto");
	if (!options.target) {
		flags.push("-march=native");
	}

	if (options.target) {
		flags.push(`--target=${options.target}`);
		log(options, `Target: ${options.target}`);
	}

	// --- Emit assembly ---
	if (options.emitAssembly) {
		const asmPath = options.outputFile + ".s";
		try {
			run(`clang ${flags.join(" ")} -S -o ${asmPath} ${irPath}`, options);
			log(options, `Wrote assembly → ${asmPath}`);
		} catch {
			console.error("Failed to emit assembly");
			process.exit(1);
		}
	}

	// --- Emit object only ---
	if (options.emitObj) {
		const objPath = options.outputFile + ".o";
		try {
			run(`clang ${flags.join(" ")} -c -o ${objPath} ${irPath} ${RUNTIME_C}`, options);
			log(options, `Wrote object → ${objPath}`);
		} catch {
			console.error("Failed to emit object file");
			process.exit(1);
		}
	}

	// --- Compile & link final binary (skip if --emit-obj only) ---
	if (!options.emitObj) {
		try {
			run(`clang ${flags.join(" ")} -o ${options.outputFile} ${irPath} ${RUNTIME_C} -lm`, options);
		} catch {
			console.error("Failed to compile with clang");
			process.exit(1);
		}
	}

	// --- Cleanup ---
	if (!options.emitIR && fs.existsSync(irPath)) {
		fs.unlinkSync(irPath);
		log(options, "Cleaned up IR file");
	}

	const totalElapsed = (performance.now() - startTotal).toFixed(1);
	log(options, `\x1b[32mDone in ${totalElapsed}ms\x1b[0m`);
}
