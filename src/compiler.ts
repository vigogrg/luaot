import { parseLua } from "./parser";
import { LLVMCodeGen } from "./codegen";
import llvm from "llvm-bindings";
import fs from "fs";
import path from "path";
import { execSync } from "child_process";

const RUNTIME_DIR = path.join(import.meta.dirname, "..", "runtime");
const RUNTIME_C = path.join(RUNTIME_DIR, "runtime.c");

export function compile(inputCode: string, outputFile: string) {
	const ast = parseLua(inputCode);

	const codeGen = new LLVMCodeGen("luaot_module");
	codeGen.generate(ast);

	if (llvm.verifyModule(codeGen.module)) {
		console.error("LLVM Module verification failed");
		const ir = codeGen.module.print();
		console.error(ir);
		process.exit(1);
	}

	const irPath = outputFile + ".ll";

	try {
		const ir = codeGen.module.print();
		fs.writeFileSync(irPath, ir);
	} catch {
		console.error("Could not write IR file");
		process.exit(1);
	}

	// Compile and link with the C runtime
	try {
		execSync(`clang -O3 -Wno-override-module -o ${outputFile} ${irPath} ${RUNTIME_C} -lm`, { stdio: "inherit" });
	} catch (e) {
		console.error("Failed to compile with clang");
		process.exit(1);
	}

	if (fs.existsSync(irPath)) {
		fs.unlinkSync(irPath);
	}
}
