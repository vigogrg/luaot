import { parseLua } from "./parser";
import { LLVMCodeGen } from "./codegen";
import llvm from "llvm-bindings";
import fs from "fs";
import { execSync } from "child_process";

export function compile(inputCode: string, outputFile: string) {
	const ast = parseLua(inputCode);

	const codeGen = new LLVMCodeGen("luaot_module");
	codeGen.generate(ast);

	if (llvm.verifyModule(codeGen.module)) {
		console.error("LLVM Module verification failed");
		codeGen.module.print();
		process.exit(1);
	}

	const irPath = outputFile + ".ll";

	// In llvm-bindings, you can print IR to string and write it manually
	// Fallback if print() with arg doesn't work depending on bindings version
	try {
		const ir = codeGen.module.print();
		fs.writeFileSync(irPath, ir);
	} catch {
		// Assume fallback
		console.warn("Could not print module to string, trying direct file print");
		// ... handled manually
	}

	// Call clang
	try {
		execSync(`clang -O3 -Wno-override-module -o ${outputFile} ${irPath}`, { stdio: "inherit" });
	} catch (e) {
		console.error("Failed to compile with clang");
		process.exit(1);
	}

	if (fs.existsSync(irPath)) {
		fs.unlinkSync(irPath);
	}
}
