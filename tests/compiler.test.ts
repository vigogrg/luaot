import { describe, test, expect, beforeAll, afterAll } from "bun:test";
import { compile } from "../src/compiler";
import { parseLua } from "../src/parser";
import { execSync } from "child_process";
import fs from "fs";
import path from "path";

const TMP_DIR = path.join(import.meta.dirname, ".tmp_test");

function compileAndRun(luaCode: string): string {
	const outputBin = path.join(TMP_DIR, `test_${Date.now()}_${Math.random().toString(36).slice(2)}`);
	compile(luaCode, {
		outputFile: outputBin,
		optLevel: "3",
		emitAssembly: false,
		emitIR: false,
		emitObj: false,
		verbose: false,
	});
	const result = execSync(outputBin, { encoding: "utf-8" });
	fs.unlinkSync(outputBin);
	return result.trim();
}

beforeAll(() => {
	fs.mkdirSync(TMP_DIR, { recursive: true });
});

afterAll(() => {
	fs.rmSync(TMP_DIR, { recursive: true, force: true });
});

// ──────────────────── Parser Tests ────────────────────

describe("Parser", () => {
	test("parses a numeric literal", () => {
		const ast = parseLua("local x = 42");
		expect(ast.type).toBe("Chunk");
		expect(ast.body.length).toBe(1);
		expect(ast.body[0].type).toBe("LocalStatement");
	});

	test("parses a for loop", () => {
		const ast = parseLua("for i = 1, 10 do print(i) end");
		expect(ast.body[0].type).toBe("ForNumericStatement");
	});

	test("parses an if-else chain", () => {
		const ast = parseLua("if true then print(1) elseif false then print(2) else print(3) end");
		expect(ast.body[0].type).toBe("IfStatement");
	});

	test("parses binary expressions", () => {
		const ast = parseLua("local x = 1 + 2 * 3");
		expect(ast.body[0].type).toBe("LocalStatement");
	});

	test("parses function declaration", () => {
		const ast = parseLua("local function foo(a, b) return a + b end");
		expect(ast.body[0].type).toBe("FunctionDeclaration");
	});
});

// ──────────────────── Compiler E2E Tests ────────────────────

describe("Compiler: Arithmetic", () => {
	test("addition", () => {
		const out = compileAndRun("print(3 + 4)");
		expect(out).toBe("7");
	});

	test("subtraction", () => {
		const out = compileAndRun("print(10 - 3)");
		expect(out).toBe("7");
	});

	test("multiplication", () => {
		const out = compileAndRun("print(6 * 7)");
		expect(out).toBe("42");
	});

	test("division", () => {
		const out = compileAndRun("print(22 / 7)");
		expect(parseFloat(out)).toBeCloseTo(3.142857, 4);
	});

	test("modulo", () => {
		const out = compileAndRun("print(10 % 3)");
		expect(out).toBe("1");
	});

	test("nested expressions", () => {
		const out = compileAndRun("print((2 + 3) * (4 - 1))");
		expect(out).toBe("15");
	});

	test("negation", () => {
		const out = compileAndRun("print(-42)");
		expect(out).toBe("-42");
	});

	test("power operator", () => {
		const out = compileAndRun("print(2 ^ 10)");
		expect(out).toBe("1024");
	});
});

describe("Compiler: Variables", () => {
	test("local declaration and print", () => {
		const out = compileAndRun(`
			local x = 99
			print(x)
		`);
		expect(out).toBe("99");
	});

	test("multiple locals", () => {
		const out = compileAndRun(`
			local a = 10
			local b = 20
			print(a + b)
		`);
		expect(out).toBe("30");
	});

	test("variable reassignment", () => {
		const out = compileAndRun(`
			local x = 5
			x = x + 10
			print(x)
		`);
		expect(out).toBe("15");
	});
});

describe("Compiler: Strings", () => {
	test("string literal print", () => {
		const out = compileAndRun('print("hello world")');
		expect(out).toBe("hello world");
	});
});

describe("Compiler: Control Flow", () => {
	test("if-true branch", () => {
		const out = compileAndRun(`
			local x = 10
			if x > 5 then
				print("big")
			else
				print("small")
			end
		`);
		expect(out).toBe("big");
	});

	test("if-false branch (else)", () => {
		const out = compileAndRun(`
			local x = 2
			if x > 5 then
				print("big")
			else
				print("small")
			end
		`);
		expect(out).toBe("small");
	});

	test("if without else", () => {
		const out = compileAndRun(`
			local x = 10
			if x > 5 then
				print("yes")
			end
			print("done")
		`);
		expect(out).toBe("yes\ndone");
	});

	test("while loop", () => {
		const out = compileAndRun(`
			local i = 0
			while i < 3 do
				print(i)
				i = i + 1
			end
		`);
		expect(out).toBe("0\n1\n2");
	});

	test("for numeric loop", () => {
		const out = compileAndRun(`
			for i = 1, 5, 1 do
				print(i)
			end
		`);
		const lines = out.split("\n");
		expect(lines.length).toBe(5);
		expect(lines[0]).toBe("1");
		expect(lines[4]).toBe("5");
	});
});

describe("Compiler: Functions", () => {
	test("simple function call", () => {
		const out = compileAndRun(`
			local function add(a, b)
				return a + b
			end
			print(add(3, 4))
		`);
		expect(out).toBe("7");
	});

	test("recursive fibonacci", () => {
		const out = compileAndRun(`
			local function fib(n)
				if n < 2 then
					return n
				end
				return fib(n - 1) + fib(n - 2)
			end
			print(fib(10))
		`);
		expect(out).toBe("55");
	});

	test("function with no return value used", () => {
		const out = compileAndRun(`
			local function dowork(x)
				print(x + 1)
			end
			dowork(41)
		`);
		expect(out).toBe("42");
	});

	test("nested function calls", () => {
		const out = compileAndRun(`
			local function double(x)
				return x * 2
			end
			local function triple(x)
				return x * 3
			end
			print(double(triple(5)))
		`);
		expect(out).toBe("30");
	});
});

describe("Compiler: Complex programs", () => {
	test("sum of 1..100", () => {
		const out = compileAndRun(`
			local sum = 0
			for i = 1, 100, 1 do
				sum = sum + i
			end
			print(sum)
		`);
		expect(out).toBe("5050");
	});

	test("nested if in loop", () => {
		const out = compileAndRun(`
			for i = 1, 6, 1 do
				if i > 3 then
					print("big")
				else
					print("small")
				end
			end
		`);
		const lines = out.split("\n");
		expect(lines).toEqual(["small", "small", "small", "big", "big", "big"]);
	});

	test("factorial via recursion", () => {
		const out = compileAndRun(`
			local function fact(n)
				if n <= 1 then
					return 1
				end
				return n * fact(n - 1)
			end
			print(fact(10))
		`);
		expect(out).toBe("3628800");
	});

	test("multiple print calls", () => {
		const out = compileAndRun(`
			print("a")
			print("b")
			print("c")
		`);
		expect(out).toBe("a\nb\nc");
	});
});
