import { compile } from "./compiler";
import fs from "fs";

function main() {
	const args = process.argv.slice(2);
	if (args.length < 1 || args.length > 2) {
		console.error("Usage: luaot <input.lua> [output_binary]");
		process.exit(1);
	}

	const inputFile = args[0] as string;
	const outputFile = args[1] || "a.out";

	const code = fs.readFileSync(inputFile, "utf-8");
	compile(code, outputFile);
}

main();
