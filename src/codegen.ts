import llvm from "llvm-bindings";
import type * as ast from "luaparse";

const TEMP_POOL_SIZE = 64;

export class LLVMCodeGen {
	private context: llvm.LLVMContext;
	public module: llvm.Module;
	private builder: llvm.IRBuilder;
	private namedValues: Map<string, llvm.AllocaInst>;
	private currentFunction: llvm.Function | null;
	private functionStack: { func: llvm.Function; savedValues: Map<string, llvm.AllocaInst>; savedBlock: llvm.BasicBlock | null; savedPool: llvm.AllocaInst[]; savedIdx: number }[];
	private runtimeFuncs: Map<string, llvm.Function>;
	private luaValueType!: llvm.StructType;
	private lvPtrType!: llvm.PointerType;
	private tempPool: llvm.AllocaInst[] = [];
	private tempIdx = 0;

	constructor(moduleName: string) {
		this.context = new llvm.LLVMContext();
		this.module = new llvm.Module(moduleName, this.context);
		this.builder = new llvm.IRBuilder(this.context);
		this.namedValues = new Map();
		this.currentFunction = null;
		this.functionStack = [];
		this.runtimeFuncs = new Map();
	}

	public generate(chunk: ast.Chunk): void {
		this.luaValueType = llvm.StructType.create(this.context, "LuaValue");
		this.luaValueType.setBody([this.builder.getInt32Ty(), this.builder.getInt32Ty(), this.builder.getDoubleTy()]);
		this.lvPtrType = llvm.PointerType.get(this.luaValueType, 0);

		this.declareRuntimeFunctions();

		const mainFuncType = llvm.FunctionType.get(this.builder.getInt32Ty(), [], false);
		this.currentFunction = llvm.Function.Create(mainFuncType, llvm.Function.LinkageTypes.ExternalLinkage, "main", this.module);
		const entry = llvm.BasicBlock.Create(this.context, "entry", this.currentFunction);
		this.builder.SetInsertPoint(entry);

		this.initTempPool();
		this.visitStatements(chunk.body);
		this.builder.CreateRet(this.builder.getInt32(0));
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

	private makeNumber(n: number): llvm.AllocaInst {
		const a = this.tmp();
		this.builder.CreateCall(this.rt("luaot_number"), [a, llvm.ConstantFP.get(this.builder.getDoubleTy(), n)]);
		return a;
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

	private visitStatements(statements: ast.Statement[]) {
		for (const stmt of statements) this.visitStatement(stmt);
	}

	private visitStatement(stmt: ast.Statement) {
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
			case "ForNumericStatement":
				this.visitForNumericStatement(stmt as ast.ForNumericStatement);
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
			savedBlock,
			savedPool: this.tempPool,
			savedIdx: this.tempIdx,
		});

		this.currentFunction = func;
		this.namedValues = new Map();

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
		this.tempPool = prev.savedPool;
		this.tempIdx = prev.savedIdx;
		if (prev.savedBlock) this.builder.SetInsertPoint(prev.savedBlock);
	}

	private visitReturnStatement(stmt: ast.ReturnStatement) {
		const retPtr = this.currentFunction!.getArg(0);
		if (stmt.arguments.length === 0) {
			this.builder.CreateCall(this.rt("luaot_nil"), [retPtr]);
		} else {
			const valPtr = this.visitExpression(stmt.arguments[0]!);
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
				const vp = this.visitExpression(init);
				const loaded = this.builder.CreateLoad(this.luaValueType, vp, "iv");
				this.builder.CreateStore(loaded, a);
			} else {
				this.builder.CreateCall(this.rt("luaot_nil"), [a]);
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
				const vp = init ? this.visitExpression(init) : this.makeNil();
				let a = this.namedValues.get(variable.name);
				if (!a) {
					a = this.alloc(variable.name);
					this.namedValues.set(variable.name, a);
				}
				const loaded = this.builder.CreateLoad(this.luaValueType, vp, "av");
				this.builder.CreateStore(loaded, a);
			} else if (variable.type === "IndexExpression") {
				const tp = this.visitExpression(variable.base);
				const kp = this.visitExpression(variable.index);
				const vp = init ? this.visitExpression(init) : this.makeNil();
				this.builder.CreateCall(this.rt("luaot_table_set"), [tp, kp, vp]);
			}
		}
	}

	private visitCallStatement(stmt: ast.CallStatement) {
		if (stmt.expression.type === "CallExpression") this.visitCallExpression(stmt.expression);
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

			const func = this.module.getFunction(fn);
			if (func) {
				const out = this.tmp();
				const args: llvm.Value[] = [out];
				for (const a of expr.arguments) args.push(this.visitExpression(a));
				this.builder.CreateCall(func, args);
				return out;
			}
			throw new Error(`Unknown function: ${fn}`);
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
			}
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

		throw new Error(`Unhandled call base: ${expr.base.type}`);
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
				const condPtr = this.visitExpression(clause.condition);
				const condBool = this.toBool(condPtr);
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
		const condPtr = this.visitExpression(stmt.condition);
		this.builder.CreateCondBr(this.toBool(condPtr), bodyBB, endBB);

		this.builder.SetInsertPoint(bodyBB);
		this.visitStatements(stmt.body);
		this.builder.CreateBr(condBB);
		this.builder.SetInsertPoint(endBB);
	}

	private visitForNumericStatement(stmt: ast.ForNumericStatement) {
		const varName = stmt.variable.name;

		const startPtr = this.visitExpression(stmt.start);
		const endPtr = this.visitExpression(stmt.end);
		const stepPtr = stmt.step ? this.visitExpression(stmt.step) : this.makeNumber(1.0);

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

	private visitExpression(expr: ast.Expression): llvm.AllocaInst {
		switch (expr.type) {
			case "NumericLiteral":
				return this.makeNumber((expr as ast.NumericLiteral).value);
			case "BooleanLiteral":
				return this.makeBoolean((expr as ast.BooleanLiteral).value);
			case "StringLiteral": {
				const raw = (expr as ast.StringLiteral).raw;
				return this.makeString(raw.replace(/(^["']|["']$)/g, ""));
			}
			case "NilLiteral":
				return this.makeNil();
			case "Identifier": {
				const v = this.namedValues.get((expr as ast.Identifier).name);
				return v || this.makeNil();
			}
			case "BinaryExpression":
				return this.visitBinaryExpression(expr as ast.BinaryExpression);
			case "UnaryExpression":
				return this.visitUnaryExpression(expr as ast.UnaryExpression);
			case "CallExpression":
				return this.visitCallExpression(expr as ast.CallExpression);
			case "TableConstructorExpression":
				return this.visitTableConstructor(expr as ast.TableConstructorExpression);
			case "IndexExpression": {
				const ie = expr as ast.IndexExpression;
				const tp = this.visitExpression(ie.base);
				const kp = this.visitExpression(ie.index);
				const out = this.tmp();
				this.builder.CreateCall(this.rt("luaot_table_get"), [out, tp, kp]);
				return out;
			}
			case "MemberExpression": {
				const me = expr as ast.MemberExpression;
				if (me.base.type === "Identifier" && (me.base as ast.Identifier).name === "os" && me.identifier.name === "clock") {
					const out = this.tmp();
					this.builder.CreateCall(this.rt("luaot_clock"), [out]);
					return out;
				}
				return this.makeNil();
			}
			case "FunctionDeclaration":
				return this.makeNil();
			default:
				throw new Error(`Unhandled expression type: ${expr.type}`);
		}
	}

	private visitBinaryExpression(expr: ast.BinaryExpression): llvm.AllocaInst {
		const lp = this.visitExpression(expr.left);
		const rp = this.visitExpression(expr.right);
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
		const rtName = opMap[expr.operator];
		if (rtName) {
			const out = this.tmp();
			this.builder.CreateCall(this.rt(rtName), [out, lp, rp]);
			return out;
		}
		throw new Error(`Unhandled operator: ${expr.operator}`);
	}

	private visitUnaryExpression(expr: ast.UnaryExpression): llvm.AllocaInst {
		const ap = this.visitExpression(expr.argument);
		const out = this.tmp();
		switch (expr.operator) {
			case "-":
				this.builder.CreateCall(this.rt("luaot_neg"), [out, ap]);
				return out;
			case "not":
				this.builder.CreateCall(this.rt("luaot_not"), [out, ap]);
				return out;
			case "#":
				return this.makeNumber(0);
			default:
				throw new Error(`Unhandled unary operator: ${expr.operator}`);
		}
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
