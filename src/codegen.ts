import llvm from "llvm-bindings";
import type * as ast from "luaparse";

const TEMP_POOL_SIZE = 64;

// Type hints for compile-time type tracking
const enum TypeHint {
	UNKNOWN = 0,
	NUMBER = 1,
	BOOLEAN = 2,
	STRING = 3,
	NIL = 4,
	TABLE = 5,
}

interface ExprResult {
	ptr: llvm.AllocaInst;
	hint: TypeHint;
}

export class LLVMCodeGen {
	private context: llvm.LLVMContext;
	public module: llvm.Module;
	private builder: llvm.IRBuilder;
	private namedValues: Map<string, llvm.AllocaInst>;
	private typeHints: Map<string, TypeHint>;
	private currentFunction: llvm.Function | null;
	private functionStack: {
		func: llvm.Function;
		savedValues: Map<string, llvm.AllocaInst>;
		savedHints: Map<string, TypeHint>;
		savedBlock: llvm.BasicBlock | null;
		savedPool: llvm.AllocaInst[];
		savedIdx: number;
	}[];
	private runtimeFuncs: Map<string, llvm.Function>;
	private luaValueType!: llvm.StructType;
	private lvPtrType!: llvm.PointerType;
	private tempPool: llvm.AllocaInst[] = [];
	private tempIdx = 0;

	// Cached type constants
	private TYPE_NUMBER_CONST!: llvm.Constant;
	private TYPE_BOOLEAN_CONST!: llvm.Constant;
	private TYPE_NIL_CONST!: llvm.Constant;

	constructor(moduleName: string) {
		this.context = new llvm.LLVMContext();
		this.module = new llvm.Module(moduleName, this.context);
		this.builder = new llvm.IRBuilder(this.context);
		this.namedValues = new Map();
		this.typeHints = new Map();
		this.currentFunction = null;
		this.functionStack = [];
		this.runtimeFuncs = new Map();
	}

	public generate(chunk: ast.Chunk): void {
		this.luaValueType = llvm.StructType.create(this.context, "LuaValue");
		this.luaValueType.setBody([this.builder.getInt32Ty(), this.builder.getInt32Ty(), this.builder.getDoubleTy()]);
		this.lvPtrType = llvm.PointerType.get(this.luaValueType, 0);

		// Cache type tag constants: LUA_TNIL=0, LUA_TNUMBER=1, LUA_TSTRING=2, LUA_TBOOLEAN=3
		this.TYPE_NIL_CONST = this.builder.getInt32(0);
		this.TYPE_NUMBER_CONST = this.builder.getInt32(1);
		this.TYPE_BOOLEAN_CONST = this.builder.getInt32(3);

		this.declareRuntimeFunctions();

		const mainFuncType = llvm.FunctionType.get(this.builder.getInt32Ty(), [], false);
		this.currentFunction = llvm.Function.Create(mainFuncType, llvm.Function.LinkageTypes.ExternalLinkage, "main", this.module);
		const entry = llvm.BasicBlock.Create(this.context, "entry", this.currentFunction);
		this.builder.SetInsertPoint(entry);

		this.initTempPool();
		this.visitStatements(chunk.body);
		const lastBlock = this.builder.GetInsertBlock();
		if (lastBlock && !lastBlock.getTerminator()) {
			this.builder.CreateRet(this.builder.getInt32(0));
		}
	}

	private initTempPool() {
		this.tempPool = [];
		this.tempIdx = 0;
		for (let i = 0; i < TEMP_POOL_SIZE; i++) {
			this.tempPool.push(this.builder.CreateAlloca(this.luaValueType, null, `t${i}`));
		}
	}

	private declareRuntimeFunctions() {
		const lvp = this.lvPtrType;
		const i32 = this.builder.getInt32Ty();
		const voidTy = this.builder.getVoidTy();
		const i8Ptr = this.builder.getInt8PtrTy();
		const dbl = this.builder.getDoubleTy();

		const d = (name: string, ret: llvm.Type, params: llvm.Type[]) => {
			const ft = llvm.FunctionType.get(ret, params, false);
			const f = llvm.Function.Create(ft, llvm.Function.LinkageTypes.ExternalLinkage, name, this.module);
			this.runtimeFuncs.set(name, f);
		};

		d("luaot_nil", voidTy, [lvp]);
		d("luaot_number", voidTy, [lvp, dbl]);
		d("luaot_string", voidTy, [lvp, i8Ptr]);
		d("luaot_boolean", voidTy, [lvp, i32]);

		d("luaot_add", voidTy, [lvp, lvp, lvp]);
		d("luaot_sub", voidTy, [lvp, lvp, lvp]);
		d("luaot_mul", voidTy, [lvp, lvp, lvp]);
		d("luaot_div", voidTy, [lvp, lvp, lvp]);
		d("luaot_mod", voidTy, [lvp, lvp, lvp]);
		d("luaot_pow", voidTy, [lvp, lvp, lvp]);
		d("luaot_neg", voidTy, [lvp, lvp]);
		d("luaot_not", voidTy, [lvp, lvp]);

		d("luaot_eq", voidTy, [lvp, lvp, lvp]);
		d("luaot_neq", voidTy, [lvp, lvp, lvp]);
		d("luaot_lt", voidTy, [lvp, lvp, lvp]);
		d("luaot_le", voidTy, [lvp, lvp, lvp]);
		d("luaot_gt", voidTy, [lvp, lvp, lvp]);
		d("luaot_ge", voidTy, [lvp, lvp, lvp]);

		d("luaot_concat", voidTy, [lvp, lvp, lvp]);
		d("luaot_print", voidTy, [lvp, i32]);
		d("luaot_tostring", voidTy, [lvp, lvp]);
		d("luaot_tonumber", voidTy, [lvp, lvp]);
		d("luaot_clock", voidTy, [lvp]);

		d("luaot_table_new", voidTy, [lvp]);
		d("luaot_table_get", voidTy, [lvp, lvp, lvp]);
		d("luaot_table_set", voidTy, [lvp, lvp, lvp]);

		d("luaot_is_truthy", i32, [lvp]);
		d("luaot_len", voidTy, [lvp, lvp]);
		d("luaot_math_floor", voidTy, [lvp, lvp]);
		d("luaot_math_pi", voidTy, [lvp]);
	}

	private rt(name: string): llvm.Function {
		const f = this.runtimeFuncs.get(name);
		if (!f) throw new Error(`Runtime function not found: ${name}`);
		return f;
	}

	private tmp(): llvm.AllocaInst {
		const slot = this.tempPool[this.tempIdx % TEMP_POOL_SIZE]!;
		this.tempIdx++;
		return slot;
	}

	private alloc(name: string): llvm.AllocaInst {
		return this.builder.CreateAlloca(this.luaValueType, null, name);
	}

	// ── Inline number helpers ──
	// These write directly to the LuaValue struct fields via GEP instead of
	// calling luaot_number(), avoiding function call overhead entirely.

	private inlineStoreNumber(ptr: llvm.AllocaInst, val: llvm.Value): void {
		// GEP to type field (index 0) and set to LUA_TNUMBER (1)
		const typeGep = this.builder.CreateInBoundsGEP(this.luaValueType, ptr, [this.builder.getInt32(0), this.builder.getInt32(0)], "tg");
		this.builder.CreateStore(this.TYPE_NUMBER_CONST, typeGep);
		// GEP to data.number field (index 2) and store the double
		const dataGep = this.builder.CreateInBoundsGEP(this.luaValueType, ptr, [this.builder.getInt32(0), this.builder.getInt32(2)], "dg");
		this.builder.CreateStore(val, dataGep);
	}

	private inlineLoadNumber(ptr: llvm.Value): llvm.Value {
		// GEP to data.number field (index 2) and load the double
		const dataGep = this.builder.CreateInBoundsGEP(this.luaValueType, ptr, [this.builder.getInt32(0), this.builder.getInt32(2)], "dn");
		return this.builder.CreateLoad(this.builder.getDoubleTy(), dataGep, "nv");
	}

	private makeNumberInline(n: number): ExprResult {
		const a = this.tmp();
		const val = llvm.ConstantFP.get(this.builder.getDoubleTy(), n);
		this.inlineStoreNumber(a, val);
		return { ptr: a, hint: TypeHint.NUMBER };
	}

	private makeNumber(n: number): llvm.AllocaInst {
		return this.makeNumberInline(n).ptr;
	}

	private makeString(s: string): llvm.AllocaInst {
		const a = this.tmp();
		const gep = this.builder.CreateGlobalStringPtr(s);
		this.builder.CreateCall(this.rt("luaot_string"), [a, gep]);
		return a;
	}

	private makeBoolean(b: boolean): llvm.AllocaInst {
		const a = this.tmp();
		this.builder.CreateCall(this.rt("luaot_boolean"), [a, this.builder.getInt32(b ? 1 : 0)]);
		return a;
	}

	private makeNil(): llvm.AllocaInst {
		const a = this.tmp();
		this.builder.CreateCall(this.rt("luaot_nil"), [a]);
		return a;
	}

	private toBool(valPtr: llvm.Value): llvm.Value {
		const truthyI32 = this.builder.CreateCall(this.rt("luaot_is_truthy"), [valPtr], "truthy");
		return this.builder.CreateICmpNE(truthyI32, this.builder.getInt32(0), "cond");
	}

	private toBoolHinted(valPtr: llvm.Value, hint: TypeHint): llvm.Value {
		if (hint === TypeHint.NUMBER) {
			// Numbers are always truthy — return true
			return this.builder.getTrue();
		}
		if (hint === TypeHint.NIL) {
			return this.builder.getFalse();
		}
		if (hint === TypeHint.BOOLEAN) {
			// Load the boolean field directly (index 1 in the union maps to data.boolean)
			// Actually safer to use runtime since boolean maps to data.boolean which is at a complex offset
			const truthyI32 = this.builder.CreateCall(this.rt("luaot_is_truthy"), [valPtr], "truthy");
			return this.builder.CreateICmpNE(truthyI32, this.builder.getInt32(0), "cond");
		}
		return this.toBool(valPtr);
	}

	private visitStatements(statements: ast.Statement[]) {
		for (const stmt of statements) this.visitStatement(stmt);
	}

	private visitStatement(stmt: ast.Statement) {
		// Skip dead code after a terminator (e.g. after return)
		const curBB = this.builder.GetInsertBlock();
		if (curBB && curBB.getTerminator()) return;
		switch (stmt.type) {
			case "LocalStatement":
				this.visitLocalStatement(stmt as ast.LocalStatement);
				break;
			case "AssignmentStatement":
				this.visitAssignmentStatement(stmt as ast.AssignmentStatement);
				break;
			case "CallStatement":
				this.visitCallStatement(stmt as ast.CallStatement);
				break;
			case "IfStatement":
				this.visitIfStatement(stmt as ast.IfStatement);
				break;
			case "WhileStatement":
				this.visitWhileStatement(stmt as ast.WhileStatement);
				break;
			case "RepeatStatement":
				this.visitRepeatStatement(stmt as ast.RepeatStatement);
				break;
			case "ForNumericStatement":
				this.visitForNumericStatement(stmt as ast.ForNumericStatement);
				break;
			case "ForGenericStatement":
				this.visitForGenericStatement(stmt as ast.ForGenericStatement);
				break;
			case "FunctionDeclaration":
				this.visitFunctionDeclaration(stmt as ast.FunctionDeclaration);
				break;
			case "ReturnStatement":
				this.visitReturnStatement(stmt as ast.ReturnStatement);
				break;
			case "DoStatement":
				this.visitStatements((stmt as ast.DoStatement).body);
				break;
			default:
				console.warn(`Unhandled statement type: ${stmt.type}`);
		}
	}

	private visitFunctionDeclaration(stmt: ast.FunctionDeclaration) {
		let funcName: string;
		if (stmt.identifier && stmt.identifier.type === "Identifier") funcName = stmt.identifier.name;
		else funcName = `__anon_${Date.now()}_${Math.random().toString(36).slice(2)}`;

		const paramTypes: llvm.Type[] = [this.lvPtrType];
		for (let i = 0; i < stmt.parameters.length; i++) paramTypes.push(this.lvPtrType);
		const funcType = llvm.FunctionType.get(this.builder.getVoidTy(), paramTypes, false);
		const func = llvm.Function.Create(funcType, llvm.Function.LinkageTypes.ExternalLinkage, funcName, this.module);

		const savedBlock = this.builder.GetInsertBlock();
		this.functionStack.push({
			func: this.currentFunction!,
			savedValues: new Map(this.namedValues),
			savedHints: new Map(this.typeHints),
			savedBlock,
			savedPool: this.tempPool,
			savedIdx: this.tempIdx,
		});

		this.currentFunction = func;
		this.namedValues = new Map();
		this.typeHints = new Map();

		const entry = llvm.BasicBlock.Create(this.context, "entry", func);
		this.builder.SetInsertPoint(entry);
		this.initTempPool();

		for (let i = 0; i < stmt.parameters.length; i++) {
			const param = stmt.parameters[i];
			if (!param || param.type !== "Identifier") continue;
			const a = this.alloc(param.name);
			const loaded = this.builder.CreateLoad(this.luaValueType, func.getArg(i + 1), "p");
			this.builder.CreateStore(loaded, a);
			this.namedValues.set(param.name, a);
		}

		this.visitStatements(stmt.body);

		const lastBB = this.builder.GetInsertBlock();
		if (lastBB && !lastBB.getTerminator()) {
			const retPtr = func.getArg(0);
			this.builder.CreateCall(this.rt("luaot_nil"), [retPtr]);
			this.builder.CreateRetVoid();
		}

		const prev = this.functionStack.pop()!;
		this.currentFunction = prev.func;
		this.namedValues = prev.savedValues;
		this.typeHints = prev.savedHints;
		this.tempPool = prev.savedPool;
		this.tempIdx = prev.savedIdx;
		if (prev.savedBlock) this.builder.SetInsertPoint(prev.savedBlock);
	}

	private visitReturnStatement(stmt: ast.ReturnStatement) {
		// In main(), there's no return pointer — just return 0
		if (this.functionStack.length === 0) {
			this.builder.CreateRet(this.builder.getInt32(0));
			return;
		}
		const retPtr = this.currentFunction!.getArg(0);
		if (stmt.arguments.length === 0) {
			this.builder.CreateCall(this.rt("luaot_nil"), [retPtr]);
		} else {
			const { ptr: valPtr } = this.visitExpressionHinted(stmt.arguments[0]!);
			const loaded = this.builder.CreateLoad(this.luaValueType, valPtr, "rv");
			this.builder.CreateStore(loaded, retPtr);
		}
		this.builder.CreateRetVoid();
	}

	private visitLocalStatement(stmt: ast.LocalStatement) {
		for (let i = 0; i < stmt.variables.length; i++) {
			const decl = stmt.variables[i];
			if (!decl || decl.type !== "Identifier") continue;
			const init = stmt.init.length > i ? stmt.init[i] : undefined;
			const a = this.alloc(decl.name);
			if (init) {
				const { ptr: vp, hint } = this.visitExpressionHinted(init);
				const loaded = this.builder.CreateLoad(this.luaValueType, vp, "iv");
				this.builder.CreateStore(loaded, a);
				this.typeHints.set(decl.name, hint);
			} else {
				this.builder.CreateCall(this.rt("luaot_nil"), [a]);
				this.typeHints.set(decl.name, TypeHint.NIL);
			}
			this.namedValues.set(decl.name, a);
		}
	}

	private visitAssignmentStatement(stmt: ast.AssignmentStatement) {
		for (let i = 0; i < stmt.variables.length; i++) {
			const variable = stmt.variables[i];
			if (!variable) continue;
			const init = stmt.init.length > i ? stmt.init[i] : undefined;

			if (variable.type === "Identifier") {
				const { ptr: vp, hint } = init ? this.visitExpressionHinted(init) : { ptr: this.makeNil(), hint: TypeHint.NIL };
				let a = this.namedValues.get(variable.name);
				if (!a) {
					a = this.alloc(variable.name);
					this.namedValues.set(variable.name, a);
				}
				const loaded = this.builder.CreateLoad(this.luaValueType, vp, "av");
				this.builder.CreateStore(loaded, a);
				this.typeHints.set(variable.name, hint);
			} else if (variable.type === "IndexExpression") {
				const tp = this.visitExpression(variable.base);
				const kp = this.visitExpression(variable.index);
				const vp = init ? this.visitExpression(init) : this.makeNil();
				this.builder.CreateCall(this.rt("luaot_table_set"), [tp, kp, vp]);
			} else if (variable.type === "MemberExpression") {
				const me = variable as ast.MemberExpression;
				const tp = this.visitExpression(me.base);
				const kp = this.makeString(me.identifier.name);
				const vp = init ? this.visitExpression(init) : this.makeNil();
				this.builder.CreateCall(this.rt("luaot_table_set"), [tp, kp, vp]);
			}
		}
	}

	private visitCallStatement(stmt: ast.CallStatement) {
		if (stmt.expression.type === "CallExpression") this.visitCallExpression(stmt.expression);
		else if (stmt.expression.type === "StringCallExpression") this.visitStringCallExpression(stmt.expression as any);
	}

	private visitCallExpression(expr: ast.CallExpression): llvm.AllocaInst {
		if (expr.base.type === "Identifier") {
			const fn = expr.base.name;
			if (fn === "print") return this.emitPrint(expr.arguments);
			if (fn === "tostring") {
				const ap = this.visitExpression(expr.arguments[0]!);
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_tostring"), [out, ap]);
				return out;
			}
			if (fn === "tonumber") {
				const ap = this.visitExpression(expr.arguments[0]!);
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_tonumber"), [out, ap]);
				return out;
			}

			// math.floor as a local alias
			if (fn === "floor") {
				const ap = this.visitExpression(expr.arguments[0]!);
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_math_floor"), [out, ap]);
				return out;
			}

			const func = this.module.getFunction(fn);
			if (func) {
				const out = this.tmp();
				const args: llvm.Value[] = [out];
				for (const a of expr.arguments) args.push(this.visitExpression(a));
				const expectedParams = func.arg_size();
				while (args.length < expectedParams) {
					args.push(this.makeNil());
				}
				if (args.length > expectedParams) {
					args.length = expectedParams;
				}
				this.builder.CreateCall(func, args);
				return out;
			}

			// Unknown function — stub as nil
			return this.makeNil();
		}

		if (expr.base.type === "MemberExpression") {
			const me = expr.base as ast.MemberExpression;
			if (me.base.type === "Identifier") {
				const obj = (me.base as ast.Identifier).name;
				const method = me.identifier.name;
				if (obj === "os" && method === "clock") {
					const out = this.tmp();
					this.builder.CreateCall(this.rt("luaot_clock"), [out]);
					return out;
				}
				if (obj === "math" && method === "floor") {
					const ap = this.visitExpression(expr.arguments[0]!);
					const out = this.tmp();
					this.builder.CreateCall(this.rt("luaot_math_floor"), [out, ap]);
					return out;
				}
			}
			for (const a of expr.arguments) this.visitExpression(a);
			return this.makeNil();
		}

		if (expr.base.type === "FunctionDeclaration") {
			const fd = expr.base as ast.FunctionDeclaration;
			const anonName = `__anon_${Date.now()}_${Math.random().toString(36).slice(2)}`;
			const origId = fd.identifier;
			(fd as any).identifier = { type: "Identifier", name: anonName };
			this.visitFunctionDeclaration(fd);
			(fd as any).identifier = origId;

			const func = this.module.getFunction(anonName);
			if (func) {
				const out = this.tmp();
				const args: llvm.Value[] = [out];
				for (const a of expr.arguments) args.push(this.visitExpression(a));
				this.builder.CreateCall(func, args);
				return out;
			}
		}

		for (const a of expr.arguments) this.visitExpression(a);
		return this.makeNil();
	}

	private emitPrint(args: ast.Expression[]): llvm.AllocaInst {
		const nargs = args.length;
		const arrType = llvm.ArrayType.get(this.luaValueType, nargs);
		const argsAlloca = this.builder.CreateAlloca(arrType, null, "pa");

		for (let i = 0; i < nargs; i++) {
			const vp = this.visitExpression(args[i]!);
			const loaded = this.builder.CreateLoad(this.luaValueType, vp, "pv");
			const gep = this.builder.CreateInBoundsGEP(arrType, argsAlloca, [this.builder.getInt32(0), this.builder.getInt32(i)], `p${i}`);
			this.builder.CreateStore(loaded, gep);
		}

		const first = this.builder.CreateInBoundsGEP(arrType, argsAlloca, [this.builder.getInt32(0), this.builder.getInt32(0)], "ap");
		this.builder.CreateCall(this.rt("luaot_print"), [first, this.builder.getInt32(nargs)]);
		return this.makeNil();
	}

	private visitIfStatement(stmt: ast.IfStatement) {
		const mergeBB = llvm.BasicBlock.Create(this.context, "ifcont", this.currentFunction!);

		for (let i = 0; i < stmt.clauses.length; i++) {
			const clause = stmt.clauses[i];
			if (!clause) continue;

			if (clause.type === "IfClause" || clause.type === "ElseifClause") {
				const { ptr: condPtr, hint } = this.visitExpressionHinted(clause.condition);
				const condBool = this.toBoolHinted(condPtr, hint);
				const thenBB = llvm.BasicBlock.Create(this.context, "then", this.currentFunction!);
				const hasNext = i + 1 < stmt.clauses.length;
				const elseBB = hasNext ? llvm.BasicBlock.Create(this.context, "else", this.currentFunction!) : mergeBB;

				this.builder.CreateCondBr(condBool, thenBB, elseBB);
				this.builder.SetInsertPoint(thenBB);
				this.visitStatements(clause.body);
				const cur = this.builder.GetInsertBlock();
				if (cur && !cur.getTerminator()) this.builder.CreateBr(mergeBB);
				if (hasNext) this.builder.SetInsertPoint(elseBB);
			} else if (clause.type === "ElseClause") {
				this.visitStatements(clause.body);
				const cur = this.builder.GetInsertBlock();
				if (cur && !cur.getTerminator()) this.builder.CreateBr(mergeBB);
			}
		}
		this.builder.SetInsertPoint(mergeBB);
	}

	private visitWhileStatement(stmt: ast.WhileStatement) {
		const condBB = llvm.BasicBlock.Create(this.context, "wcond", this.currentFunction!);
		const bodyBB = llvm.BasicBlock.Create(this.context, "wbody", this.currentFunction!);
		const endBB = llvm.BasicBlock.Create(this.context, "wend", this.currentFunction!);

		this.builder.CreateBr(condBB);
		this.builder.SetInsertPoint(condBB);
		const { ptr: condPtr, hint } = this.visitExpressionHinted(stmt.condition);
		this.builder.CreateCondBr(this.toBoolHinted(condPtr, hint), bodyBB, endBB);

		this.builder.SetInsertPoint(bodyBB);
		this.visitStatements(stmt.body);
		this.builder.CreateBr(condBB);
		this.builder.SetInsertPoint(endBB);
	}

	private visitRepeatStatement(stmt: ast.RepeatStatement) {
		const bodyBB = llvm.BasicBlock.Create(this.context, "rbody", this.currentFunction!);
		const condBB = llvm.BasicBlock.Create(this.context, "rcond", this.currentFunction!);
		const endBB = llvm.BasicBlock.Create(this.context, "rend", this.currentFunction!);

		this.builder.CreateBr(bodyBB);
		this.builder.SetInsertPoint(bodyBB);
		this.visitStatements(stmt.body);
		this.builder.CreateBr(condBB);

		this.builder.SetInsertPoint(condBB);
		const { ptr: condPtr, hint } = this.visitExpressionHinted(stmt.condition);
		this.builder.CreateCondBr(this.toBoolHinted(condPtr, hint), endBB, bodyBB);

		this.builder.SetInsertPoint(endBB);
	}

	private visitForGenericStatement(stmt: ast.ForGenericStatement) {
		for (const iter of stmt.iterators) {
			this.visitExpression(iter);
		}
	}

	private visitStringCallExpression(expr: any): llvm.AllocaInst {
		const base = expr.base;
		const methodName: string = expr.identifier?.name || expr.identifier || "";
		if (base.type === "Identifier") {
			const objPtr = this.visitExpression(base);
			const keyPtr = this.makeString(methodName);
			const funcValPtr = this.tmp();
			this.builder.CreateCall(this.rt("luaot_table_get"), [funcValPtr, objPtr, keyPtr]);
		}
		return this.makeNil();
	}

	// ═══════════════════════════════════════════════════════════
	// OPTIMIZED FOR LOOP — uses raw doubles when all bounds are numeric
	// ═══════════════════════════════════════════════════════════

	private visitForNumericStatement(stmt: ast.ForNumericStatement) {
		const varName = stmt.variable.name;

		const startResult = this.visitExpressionHinted(stmt.start);
		const endResult = this.visitExpressionHinted(stmt.end);
		const stepResult = stmt.step ? this.visitExpressionHinted(stmt.step) : { ptr: this.makeNumber(1.0), hint: TypeHint.NUMBER };

		const allNumeric = startResult.hint === TypeHint.NUMBER && endResult.hint === TypeHint.NUMBER && stepResult.hint === TypeHint.NUMBER;

		if (allNumeric) {
			this.emitForNumericFast(stmt, startResult, endResult, stepResult);
		} else {
			this.emitForNumericSlow(stmt, startResult.ptr, endResult.ptr, stepResult.ptr);
		}
	}

	/** Fast path: counter, end, step are all raw doubles — no LuaValue boxing in the hot loop */
	private emitForNumericFast(stmt: ast.ForNumericStatement, startResult: ExprResult, endResult: ExprResult, stepResult: ExprResult) {
		const varName = stmt.variable.name;
		const dblTy = this.builder.getDoubleTy();

		// Extract raw doubles from start/end/step
		const startDbl = this.inlineLoadNumber(startResult.ptr);
		const endDbl = this.inlineLoadNumber(endResult.ptr);
		const stepDbl = this.inlineLoadNumber(stepResult.ptr);

		// Store end/step as raw doubles (they don't change)
		const endDblStore = this.builder.CreateAlloca(dblTy, null, "fend_d");
		const stepDblStore = this.builder.CreateAlloca(dblTy, null, "fstep_d");
		this.builder.CreateStore(endDbl, endDblStore);
		this.builder.CreateStore(stepDbl, stepDblStore);

		// Iterator as raw double
		const iterDblStore = this.builder.CreateAlloca(dblTy, null, "fiter_d");
		this.builder.CreateStore(startDbl, iterDblStore);

		// We also need a LuaValue alloca for the loop variable (used in the body)
		const iterLV = this.alloc(varName);
		this.inlineStoreNumber(iterLV, startDbl);

		const oldVar = this.namedValues.get(varName);
		const oldHint = this.typeHints.get(varName);
		this.namedValues.set(varName, iterLV);
		this.typeHints.set(varName, TypeHint.NUMBER);

		const condBB = llvm.BasicBlock.Create(this.context, "ffcond", this.currentFunction!);
		const bodyBB = llvm.BasicBlock.Create(this.context, "ffbody", this.currentFunction!);
		const endBB = llvm.BasicBlock.Create(this.context, "ffend", this.currentFunction!);

		this.builder.CreateBr(condBB);
		this.builder.SetInsertPoint(condBB);

		// Load counter and end as raw doubles, compare directly
		const curIter = this.builder.CreateLoad(dblTy, iterDblStore, "ci");
		const curEnd = this.builder.CreateLoad(dblTy, endDblStore, "ce");
		const cmp = this.builder.CreateFCmpOLE(curIter, curEnd, "fcmp");
		this.builder.CreateCondBr(cmp, bodyBB, endBB);

		this.builder.SetInsertPoint(bodyBB);
		const savedTempIdx = this.tempIdx;
		this.visitStatements(stmt.body);
		this.tempIdx = savedTempIdx;

		// Increment counter with raw double add
		const curStep = this.builder.CreateLoad(dblTy, stepDblStore, "cs");
		const curIterPost = this.builder.CreateLoad(dblTy, iterDblStore, "cip");
		const nextIter = this.builder.CreateFAdd(curIterPost, curStep, "fnext");
		this.builder.CreateStore(nextIter, iterDblStore);

		// Also update the LuaValue for use in the body
		this.inlineStoreNumber(iterLV, nextIter);

		this.builder.CreateBr(condBB);

		this.builder.SetInsertPoint(endBB);
		if (oldVar) {
			this.namedValues.set(varName, oldVar);
			this.typeHints.set(varName, oldHint ?? TypeHint.UNKNOWN);
		} else {
			this.namedValues.delete(varName);
			this.typeHints.delete(varName);
		}
	}

	/** Slow path: fallback to LuaValue-based loop (original implementation) */
	private emitForNumericSlow(stmt: ast.ForNumericStatement, startPtr: llvm.AllocaInst, endPtr: llvm.AllocaInst, stepPtr: llvm.AllocaInst) {
		const varName = stmt.variable.name;

		const endStore = this.alloc("end");
		const stepStore = this.alloc("step");
		let loaded = this.builder.CreateLoad(this.luaValueType, endPtr, "ev");
		this.builder.CreateStore(loaded, endStore);
		loaded = this.builder.CreateLoad(this.luaValueType, stepPtr, "sv");
		this.builder.CreateStore(loaded, stepStore);

		const iterVar = this.alloc(varName);
		loaded = this.builder.CreateLoad(this.luaValueType, startPtr, "s");
		this.builder.CreateStore(loaded, iterVar);

		const oldVar = this.namedValues.get(varName);
		this.namedValues.set(varName, iterVar);
		this.typeHints.set(varName, TypeHint.NUMBER);

		const condBB = llvm.BasicBlock.Create(this.context, "fcond", this.currentFunction!);
		const bodyBB = llvm.BasicBlock.Create(this.context, "fbody", this.currentFunction!);
		const endBB = llvm.BasicBlock.Create(this.context, "fend", this.currentFunction!);

		this.builder.CreateBr(condBB);
		this.builder.SetInsertPoint(condBB);

		const cmpOut = this.tmp();
		this.builder.CreateCall(this.rt("luaot_le"), [cmpOut, iterVar, endStore]);
		this.builder.CreateCondBr(this.toBool(cmpOut), bodyBB, endBB);

		this.builder.SetInsertPoint(bodyBB);
		const savedTempIdx = this.tempIdx;
		this.visitStatements(stmt.body);
		this.tempIdx = savedTempIdx;

		const nextOut = this.tmp();
		this.builder.CreateCall(this.rt("luaot_add"), [nextOut, iterVar, stepStore]);
		loaded = this.builder.CreateLoad(this.luaValueType, nextOut, "nv");
		this.builder.CreateStore(loaded, iterVar);
		this.builder.CreateBr(condBB);

		this.builder.SetInsertPoint(endBB);
		if (oldVar) this.namedValues.set(varName, oldVar);
		else this.namedValues.delete(varName);
	}

	// ═══════════════════════════════════════════════════════════
	// EXPRESSION VISITORS with type hints
	// ═══════════════════════════════════════════════════════════

	/** Backward-compatible wrapper — returns just the pointer */
	private visitExpression(expr: ast.Expression): llvm.AllocaInst {
		return this.visitExpressionHinted(expr).ptr;
	}

	/** Returns both pointer and type hint for optimization */
	private visitExpressionHinted(expr: ast.Expression): ExprResult {
		switch (expr.type) {
			case "NumericLiteral":
				return this.makeNumberInline((expr as ast.NumericLiteral).value);
			case "BooleanLiteral":
				return { ptr: this.makeBoolean((expr as ast.BooleanLiteral).value), hint: TypeHint.BOOLEAN };
			case "StringLiteral": {
				const raw = (expr as ast.StringLiteral).raw;
				return { ptr: this.makeString(raw.replace(/(^["']|["']$)/g, "")), hint: TypeHint.STRING };
			}
			case "NilLiteral":
				return { ptr: this.makeNil(), hint: TypeHint.NIL };
			case "VarargLiteral":
				return { ptr: this.makeNil(), hint: TypeHint.NIL };
			case "Identifier": {
				const name = (expr as ast.Identifier).name;
				const v = this.namedValues.get(name);
				const hint = this.typeHints.get(name) ?? TypeHint.UNKNOWN;
				return { ptr: v || this.makeNil(), hint: v ? hint : TypeHint.NIL };
			}
			case "BinaryExpression":
				return this.visitBinaryExpressionHinted(expr as ast.BinaryExpression);
			case "LogicalExpression":
				return { ptr: this.visitLogicalExpression(expr as any), hint: TypeHint.UNKNOWN };
			case "UnaryExpression":
				return this.visitUnaryExpressionHinted(expr as ast.UnaryExpression);
			case "CallExpression":
				return { ptr: this.visitCallExpression(expr as ast.CallExpression), hint: TypeHint.UNKNOWN };
			case "StringCallExpression":
				return { ptr: this.visitStringCallExpression(expr as any), hint: TypeHint.UNKNOWN };
			case "TableConstructorExpression":
				return { ptr: this.visitTableConstructor(expr as ast.TableConstructorExpression), hint: TypeHint.TABLE };
			case "IndexExpression": {
				const ie = expr as ast.IndexExpression;
				const tp = this.visitExpression(ie.base);
				const kp = this.visitExpression(ie.index);
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_table_get"), [out, tp, kp]);
				return { ptr: out, hint: TypeHint.UNKNOWN };
			}
			case "MemberExpression": {
				const me = expr as ast.MemberExpression;
				if (me.base.type === "Identifier") {
					const objName = (me.base as ast.Identifier).name;
					const propName = me.identifier.name;
					if (objName === "os" && propName === "clock") {
						const out = this.tmp();
						this.builder.CreateCall(this.rt("luaot_clock"), [out]);
						return { ptr: out, hint: TypeHint.NUMBER };
					}
					if (objName === "math" && propName === "pi") {
						const out = this.tmp();
						this.builder.CreateCall(this.rt("luaot_math_pi"), [out]);
						return { ptr: out, hint: TypeHint.NUMBER };
					}
					if (objName === "math" && propName === "floor") {
						return { ptr: this.makeNil(), hint: TypeHint.UNKNOWN };
					}
				}
				const tablePtr = this.visitExpression(me.base);
				const keyPtr = this.makeString(me.identifier.name);
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_table_get"), [out, tablePtr, keyPtr]);
				return { ptr: out, hint: TypeHint.UNKNOWN };
			}
			case "FunctionDeclaration":
				return { ptr: this.makeNil(), hint: TypeHint.NIL };
			default:
				throw new Error(`Unhandled expression type: ${expr.type}`);
		}
	}

	// ═══════════════════════════════════════════════════════════
	// OPTIMIZED BINARY EXPRESSION — inline arithmetic for known numbers
	// ═══════════════════════════════════════════════════════════

	private visitBinaryExpressionHinted(expr: ast.BinaryExpression): ExprResult {
		const leftResult = this.visitExpressionHinted(expr.left);
		const rightResult = this.visitExpressionHinted(expr.right);

		const bothNumbers = leftResult.hint === TypeHint.NUMBER && rightResult.hint === TypeHint.NUMBER;

		// ── Constant folding: both are numeric literals → compute at compile time ──
		if (expr.left.type === "NumericLiteral" && expr.right.type === "NumericLiteral") {
			const lv = (expr.left as ast.NumericLiteral).value;
			const rv = (expr.right as ast.NumericLiteral).value;
			let result: number | undefined;
			switch (expr.operator) {
				case "+":
					result = lv + rv;
					break;
				case "-":
					result = lv - rv;
					break;
				case "*":
					result = lv * rv;
					break;
				case "/":
					result = lv / rv;
					break;
				case "%":
					result = lv % rv;
					break;
				case "^":
					result = lv ** rv;
					break;
			}
			if (result !== undefined) {
				return this.makeNumberInline(result);
			}
			// Comparison constant folding
			let boolResult: boolean | undefined;
			switch (expr.operator) {
				case "==":
					boolResult = lv === rv;
					break;
				case "~=":
					boolResult = lv !== rv;
					break;
				case "<":
					boolResult = lv < rv;
					break;
				case "<=":
					boolResult = lv <= rv;
					break;
				case ">":
					boolResult = lv > rv;
					break;
				case ">=":
					boolResult = lv >= rv;
					break;
			}
			if (boolResult !== undefined) {
				return { ptr: this.makeBoolean(boolResult), hint: TypeHint.BOOLEAN };
			}
		}

		// ── Inline arithmetic: both operands known to be NUMBER → direct LLVM double ops ──
		if (bothNumbers) {
			const arithOps: Record<string, (a: llvm.Value, b: llvm.Value, name: string) => llvm.Value> = {
				"+": (a, b, n) => this.builder.CreateFAdd(a, b, n),
				"-": (a, b, n) => this.builder.CreateFSub(a, b, n),
				"*": (a, b, n) => this.builder.CreateFMul(a, b, n),
				"/": (a, b, n) => this.builder.CreateFDiv(a, b, n),
				"%": (a, b, n) => this.builder.CreateFRem(a, b, n),
			};

			const arithFn = arithOps[expr.operator];
			if (arithFn) {
				const lDbl = this.inlineLoadNumber(leftResult.ptr);
				const rDbl = this.inlineLoadNumber(rightResult.ptr);
				const resultDbl = arithFn(lDbl, rDbl, "nr");
				const out = this.tmp();
				this.inlineStoreNumber(out, resultDbl);
				return { ptr: out, hint: TypeHint.NUMBER };
			}

			// Inline comparisons for known numbers
			const cmpOps: Record<string, llvm.FCmpInst.Predicate> = {
				"==": 1, // OEQ
				"~=": 6, // UNE
				"<": 2, // OLT
				"<=": 3, // OLE
				">": 4, // OGT
				">=": 5, // OGE
			};

			// For comparisons, use fcmp + store boolean result
			if (expr.operator in cmpOps) {
				const lDbl = this.inlineLoadNumber(leftResult.ptr);
				const rDbl = this.inlineLoadNumber(rightResult.ptr);
				let cmpResult: llvm.Value;
				switch (expr.operator) {
					case "==":
						cmpResult = this.builder.CreateFCmpOEQ(lDbl, rDbl, "ceq");
						break;
					case "~=":
						cmpResult = this.builder.CreateFCmpUNE(lDbl, rDbl, "cne");
						break;
					case "<":
						cmpResult = this.builder.CreateFCmpOLT(lDbl, rDbl, "clt");
						break;
					case "<=":
						cmpResult = this.builder.CreateFCmpOLE(lDbl, rDbl, "cle");
						break;
					case ">":
						cmpResult = this.builder.CreateFCmpOGT(lDbl, rDbl, "cgt");
						break;
					case ">=":
						cmpResult = this.builder.CreateFCmpOGE(lDbl, rDbl, "cge");
						break;
					default:
						cmpResult = this.builder.CreateFCmpOEQ(lDbl, rDbl, "ceq");
						break;
				}
				const boolInt = this.builder.CreateZExt(cmpResult, this.builder.getInt32Ty(), "bi");
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_boolean"), [out, boolInt]);
				return { ptr: out, hint: TypeHint.BOOLEAN };
			}

			// Power: still use runtime (pow() call is complex)
			if (expr.operator === "^") {
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_pow"), [out, leftResult.ptr, rightResult.ptr]);
				return { ptr: out, hint: TypeHint.NUMBER };
			}
		}

		// ── Fallback: use runtime functions ──
		const opMap: Record<string, string> = {
			"+": "luaot_add",
			"-": "luaot_sub",
			"*": "luaot_mul",
			"/": "luaot_div",
			"%": "luaot_mod",
			"^": "luaot_pow",
			"==": "luaot_eq",
			"~=": "luaot_neq",
			"<": "luaot_lt",
			"<=": "luaot_le",
			">": "luaot_gt",
			">=": "luaot_ge",
			"..": "luaot_concat",
		};
		const resultHintMap: Record<string, TypeHint> = {
			"+": TypeHint.NUMBER,
			"-": TypeHint.NUMBER,
			"*": TypeHint.NUMBER,
			"/": TypeHint.NUMBER,
			"%": TypeHint.NUMBER,
			"^": TypeHint.NUMBER,
			"==": TypeHint.BOOLEAN,
			"~=": TypeHint.BOOLEAN,
			"<": TypeHint.BOOLEAN,
			"<=": TypeHint.BOOLEAN,
			">": TypeHint.BOOLEAN,
			">=": TypeHint.BOOLEAN,
			"..": TypeHint.STRING,
		};
		const rtName = opMap[expr.operator];
		if (rtName) {
			const out = this.tmp();
			this.builder.CreateCall(this.rt(rtName), [out, leftResult.ptr, rightResult.ptr]);
			return { ptr: out, hint: resultHintMap[expr.operator] ?? TypeHint.UNKNOWN };
		}
		throw new Error(`Unhandled operator: ${expr.operator}`);
	}

	private visitUnaryExpressionHinted(expr: ast.UnaryExpression): ExprResult {
		const { ptr: ap, hint: argHint } = this.visitExpressionHinted(expr.argument);

		if (expr.operator === "-" && argHint === TypeHint.NUMBER) {
			// Inline negation for known numbers
			const dbl = this.inlineLoadNumber(ap);
			const neg = this.builder.CreateFNeg(dbl, "fneg");
			const out = this.tmp();
			this.inlineStoreNumber(out, neg);
			return { ptr: out, hint: TypeHint.NUMBER };
		}

		const out = this.tmp();
		switch (expr.operator) {
			case "-":
				this.builder.CreateCall(this.rt("luaot_neg"), [out, ap]);
				return { ptr: out, hint: TypeHint.NUMBER };
			case "not":
				this.builder.CreateCall(this.rt("luaot_not"), [out, ap]);
				return { ptr: out, hint: TypeHint.BOOLEAN };
			case "#":
				this.builder.CreateCall(this.rt("luaot_len"), [out, ap]);
				return { ptr: out, hint: TypeHint.NUMBER };
			default:
				throw new Error(`Unhandled unary operator: ${expr.operator}`);
		}
	}

	private visitLogicalExpression(expr: { operator: string; left: ast.Expression; right: ast.Expression }): llvm.AllocaInst {
		const result = this.alloc("logres");
		const { ptr: leftPtr, hint } = this.visitExpressionHinted(expr.left);

		const leftTruthy = this.toBoolHinted(leftPtr, hint);

		const rhsBB = llvm.BasicBlock.Create(this.context, "lor_rhs", this.currentFunction!);
		const mergeBB = llvm.BasicBlock.Create(this.context, "lor_merge", this.currentFunction!);

		if (expr.operator === "or") {
			const leftLoaded = this.builder.CreateLoad(this.luaValueType, leftPtr, "lv");
			this.builder.CreateStore(leftLoaded, result);
			this.builder.CreateCondBr(leftTruthy, mergeBB, rhsBB);
		} else {
			const leftLoaded = this.builder.CreateLoad(this.luaValueType, leftPtr, "lv");
			this.builder.CreateStore(leftLoaded, result);
			this.builder.CreateCondBr(leftTruthy, rhsBB, mergeBB);
		}

		this.builder.SetInsertPoint(rhsBB);
		const rightPtr = this.visitExpression(expr.right);
		const rightLoaded = this.builder.CreateLoad(this.luaValueType, rightPtr, "rv");
		this.builder.CreateStore(rightLoaded, result);
		this.builder.CreateBr(mergeBB);

		this.builder.SetInsertPoint(mergeBB);
		return result;
	}

	private visitTableConstructor(expr: ast.TableConstructorExpression): llvm.AllocaInst {
		const ta = this.alloc("table");
		this.builder.CreateCall(this.rt("luaot_table_new"), [ta]);
		for (let i = 0; i < expr.fields.length; i++) {
			const field = expr.fields[i];
			if (!field) continue;
			if (field.type === "TableKeyString") {
				const kp = this.makeString(field.key.name);
				const vp = this.visitExpression(field.value);
				this.builder.CreateCall(this.rt("luaot_table_set"), [ta, kp, vp]);
			} else if (field.type === "TableKey") {
				const kp = this.visitExpression(field.key);
				const vp = this.visitExpression(field.value);
				this.builder.CreateCall(this.rt("luaot_table_set"), [ta, kp, vp]);
			} else if (field.type === "TableValue") {
				const kp = this.makeNumber(i + 1);
				const vp = this.visitExpression(field.value);
				this.builder.CreateCall(this.rt("luaot_table_set"), [ta, kp, vp]);
			}
		}
		return ta;
	}
}
