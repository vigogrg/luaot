import { compile, type CompileOptions } from "./compiler";
import fs from "fs";
import path from "path";

const VERSION = "0.1.0";

const HELP = `\x1b[1mluaot\x1b[0m — Lua ahead-of-time compiler

\x1b[1mUsage:\x1b[0m
  luaot <input.lua> [options]

\x1b[1mOptions:\x1b[0m
  -o, --output <file>      Output file path (default: a.out)
  -t, --target <triple>    Cross-compilation target triple
                           e.g. x86_64-unknown-linux-gnu, aarch64-apple-darwin
  -O, --opt <level>        Optimization level: 0, 1, 2, 3, s, z (default: 3)
  -S, --assembly           Also emit assembly (.s) file
      --emit-ir            Keep the LLVM IR (.ll) file
      --emit-obj           Emit object file (.o) only, don't link
  -v, --verbose            Print compilation commands and timing
  -h, --help               Show this help message
      --version            Print version
`;

function parseArgs(argv: string[]): { inputFile: string; options: CompileOptions } {
	const options: CompileOptions = {
		outputFile: "a.out",
		optLevel: "3",
		emitAssembly: false,
		emitIR: false,
		emitObj: false,
		verbose: false,
	};

	let inputFile: string | null = null;
	let i = 0;

	while (i < argv.length) {
		const arg = argv[i]!;

		// Handle --key=value style
		if (arg.startsWith("--") && arg.includes("=")) {
			const [key, ...rest] = arg.split("=");
			const value = rest.join("=");

			switch (key) {
				case "--output":
					options.outputFile = value!;
					break;
				case "--target":
					options.target = value;
					break;
				case "--opt":
					options.optLevel = value!;
					break;
				default:
					console.error(`Unknown option: ${key}`);
					process.exit(1);
			}
			i++;
			continue;
		}

		switch (arg) {
			case "-h":
			case "--help":
				console.log(HELP);
				process.exit(0);
				break;

			case "--version":
				console.log(`luaot v${VERSION}`);
				process.exit(0);
				break;

			case "-o":
			case "--output":
				options.outputFile = argv[++i]!;
				break;

			case "-t":
			case "--target":
				options.target = argv[++i];
				break;

			case "-O":
			case "--opt":
				options.optLevel = argv[++i]!;
				break;

			case "-S":
			case "--assembly":
				options.emitAssembly = true;
				break;

			case "--emit-ir":
				options.emitIR = true;
				break;

			case "--emit-obj":
				options.emitObj = true;
				break;

			case "-v":
			case "--verbose":
				options.verbose = true;
				break;

			default:
				if (arg.startsWith("-")) {
					// Handle combined short opts like -Sv
					if (arg.startsWith("-") && !arg.startsWith("--") && arg.length > 2) {
						for (const ch of arg.slice(1)) {
							switch (ch) {
								case "S":
									options.emitAssembly = true;
									break;
								case "v":
									options.verbose = true;
									break;
								default:
									console.error(`Unknown flag: -${ch}`);
									process.exit(1);
							}
						}
					} else {
						console.error(`Unknown option: ${arg}`);
						process.exit(1);
					}
				} else if (!inputFile) {
					inputFile = arg;
				} else {
					console.error(`Unexpected argument: ${arg}`);
					process.exit(1);
				}
		}
		i++;
	}

	if (!inputFile) {
		console.error("Error: No input file specified.\n");
		console.log(HELP);
		process.exit(1);
	}

	// Default output name from input file
	if (options.outputFile === "a.out") {
		const base = path.basename(inputFile, path.extname(inputFile));
		options.outputFile = base;
	}

	return { inputFile, options };
}

function main() {
	const { inputFile, options } = parseArgs(process.argv.slice(2));

	if (!fs.existsSync(inputFile)) {
		console.error(`Error: File not found: ${inputFile}`);
		process.exit(1);
	}

	const code = fs.readFileSync(inputFile, "utf-8");
	compile(code, options);
}

main();
