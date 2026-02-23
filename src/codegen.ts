import llvm from "llvm-bindings";
import type * as ast from "luaparse";

export class LLVMCodeGen {
	private context: llvm.LLVMContext;
	public module: llvm.Module;
	private builder: llvm.IRBuilder;
	private namedValues: Map<string, llvm.AllocaInst>;
	private currentFunction: llvm.Function | null;
	private functionStack: { func: llvm.Function; savedValues: Map<string, llvm.AllocaInst>; savedBlock: llvm.BasicBlock | null }[];

	constructor(moduleName: string) {
		this.context = new llvm.LLVMContext();
		this.module = new llvm.Module(moduleName, this.context);
		this.builder = new llvm.IRBuilder(this.context);
		this.namedValues = new Map();
		this.currentFunction = null;
		this.functionStack = [];
	}

	public generate(chunk: ast.Chunk): void {
		const mainFuncType = llvm.FunctionType.get(this.builder.getInt32Ty(), [], false);
		this.currentFunction = llvm.Function.Create(mainFuncType, llvm.Function.LinkageTypes.ExternalLinkage, "main", this.module);

		const entry = llvm.BasicBlock.Create(this.context, "entry", this.currentFunction);
		this.builder.SetInsertPoint(entry);

		// Declare printf
		const int8PtrType = this.builder.getInt8PtrTy();
		const printfType = llvm.FunctionType.get(this.builder.getInt32Ty(), [int8PtrType], true);
		llvm.Function.Create(printfType, llvm.Function.LinkageTypes.ExternalLinkage, "printf", this.module);

		this.visitStatements(chunk.body);
		this.builder.CreateRet(this.builder.getInt32(0));
	}

	private visitStatements(statements: ast.Statement[]) {
		for (const stmt of statements) {
			this.visitStatement(stmt);
		}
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
			default:
				console.warn(`Unhandled statement type: ${stmt.type}`);
		}
	}

	// ── Function Declarations ──

	private visitFunctionDeclaration(stmt: ast.FunctionDeclaration) {
		// Determine function name
		let funcName: string;
		if (stmt.identifier && stmt.identifier.type === "Identifier") {
			funcName = stmt.identifier.name;
		} else {
			funcName = `__anon_${Date.now()}`;
		}

		// All params are double for now
		const paramTypes: llvm.Type[] = stmt.parameters.map(() => this.builder.getDoubleTy());
		const funcType = llvm.FunctionType.get(this.builder.getDoubleTy(), paramTypes, false);
		const func = llvm.Function.Create(funcType, llvm.Function.LinkageTypes.ExternalLinkage, funcName, this.module);

		// Save current context including insert block
		const savedBlock = this.builder.GetInsertBlock();
		this.functionStack.push({
			func: this.currentFunction!,
			savedValues: new Map(this.namedValues),
			savedBlock,
		});

		this.currentFunction = func;
		this.namedValues = new Map();

		const entry = llvm.BasicBlock.Create(this.context, "entry", func);
		this.builder.SetInsertPoint(entry);

		// Bind parameters
		for (let i = 0; i < stmt.parameters.length; i++) {
			const param = stmt.parameters[i];
			if (!param || param.type !== "Identifier") continue;
			const alloca = this.builder.CreateAlloca(this.builder.getDoubleTy(), null, param.name);
			this.builder.CreateStore(func.getArg(i), alloca);
			this.namedValues.set(param.name, alloca);
		}

		this.visitStatements(stmt.body);

		// If no return statement was encountered, add default return 0.0
		const lastBB = this.builder.GetInsertBlock();
		if (lastBB && !lastBB.getTerminator()) {
			this.builder.CreateRet(llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0));
		}

		// Restore previous context
		const prev = this.functionStack.pop()!;
		this.currentFunction = prev.func;
		this.namedValues = prev.savedValues;

		// Restore insert point to where we were in the parent function
		if (prev.savedBlock) {
			this.builder.SetInsertPoint(prev.savedBlock);
		}
	}

	private visitReturnStatement(stmt: ast.ReturnStatement) {
		if (stmt.arguments.length === 0) {
			this.builder.CreateRet(llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0));
		} else {
			const val = this.visitExpression(stmt.arguments[0]!);
			this.builder.CreateRet(val);
		}
	}

	// ── Variables ──

	private visitLocalStatement(stmt: ast.LocalStatement) {
		for (let i = 0; i < stmt.variables.length; i++) {
			const decl = stmt.variables[i];
			if (!decl || decl.type !== "Identifier") continue;

			const init = stmt.init.length > i ? stmt.init[i] : undefined;
			const name = decl.name;

			let initVal: llvm.Value;
			if (init) {
				initVal = this.visitExpression(init);
			} else {
				initVal = llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0);
			}

			const alloca = this.builder.CreateAlloca(initVal.getType(), null, name);
			this.builder.CreateStore(initVal, alloca);
			this.namedValues.set(name, alloca);
		}
	}

	private visitAssignmentStatement(stmt: ast.AssignmentStatement) {
		for (let i = 0; i < stmt.variables.length; i++) {
			const variable = stmt.variables[i];
			if (!variable) continue;

			const init = stmt.init.length > i ? stmt.init[i] : undefined;

			if (variable.type === "Identifier") {
				const name = variable.name;
				const val = init ? this.visitExpression(init) : llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0);

				let alloca = this.namedValues.get(name);
				if (!alloca) {
					alloca = this.builder.CreateAlloca(val.getType(), null, name);
					this.namedValues.set(name, alloca);
				}

				this.builder.CreateStore(val, alloca);
			} else {
				console.warn(`Unhandled assignment target type: ${variable.type}`);
			}
		}
	}

	// ── Calls ──

	private visitCallStatement(stmt: ast.CallStatement) {
		if (stmt.expression.type === "CallExpression") {
			this.visitCallExpression(stmt.expression);
		}
	}

	private visitCallExpression(expr: ast.CallExpression): llvm.Value {
		if (expr.base.type === "Identifier") {
			const funcName = expr.base.name;

			if (funcName === "print") {
				return this.emitPrint(expr.arguments);
			}

			// Look up user-defined function
			const func = this.module.getFunction(funcName);
			if (func) {
				const args = expr.arguments.map((a) => this.visitExpression(a));
				return this.builder.CreateCall(func, args, "calltmp");
			}

			throw new Error(`Unknown function: ${funcName}`);
		}
		throw new Error(`Unhandled call base: ${expr.base.type}`);
	}

	private emitPrint(args: ast.Expression[]): llvm.Value {
		const printfFunc = this.module.getFunction("printf");
		if (!printfFunc) throw new Error("printf not found");

		for (const arg of args) {
			const val = this.visitExpression(arg);
			let formatStr: llvm.Value;

			if (val.getType().isDoubleTy()) {
				// Use %.14g for cleaner number output (matches Lua's default format)
				formatStr = this.builder.CreateGlobalStringPtr("%.14g\n");
			} else if (val.getType().isIntegerTy(1)) {
				formatStr = this.builder.CreateGlobalStringPtr("%d\n");
			} else if (val.getType().isPointerTy()) {
				formatStr = this.builder.CreateGlobalStringPtr("%s\n");
			} else {
				formatStr = this.builder.CreateGlobalStringPtr("?\n");
			}

			this.builder.CreateCall(printfFunc, [formatStr, val]);
		}
		return llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0);
	}

	// ── Control Flow ──

	private visitIfStatement(stmt: ast.IfStatement) {
		const mergeBB = llvm.BasicBlock.Create(this.context, "ifcont", this.currentFunction!);

		for (let i = 0; i < stmt.clauses.length; i++) {
			const clause = stmt.clauses[i];
			if (!clause) continue;

			if (clause.type === "IfClause" || clause.type === "ElseifClause") {
				const condV = this.visitExpression(clause.condition);
				let condBool = condV;
				if (condV.getType().isDoubleTy()) {
					condBool = this.builder.CreateFCmpONE(condV, llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0), "ifcond");
				}

				const thenBB = llvm.BasicBlock.Create(this.context, "then", this.currentFunction!);
				const hasNextClause = i + 1 < stmt.clauses.length;
				const elseBB = hasNextClause ? llvm.BasicBlock.Create(this.context, "else", this.currentFunction!) : mergeBB;

				this.builder.CreateCondBr(condBool, thenBB, elseBB);

				this.builder.SetInsertPoint(thenBB);
				this.visitStatements(clause.body);
				// Only branch to merge if no terminator (i.e., no return statement)
				const curBB = this.builder.GetInsertBlock();
				if (curBB && !curBB.getTerminator()) {
					this.builder.CreateBr(mergeBB);
				}

				if (hasNextClause) {
					this.builder.SetInsertPoint(elseBB);
				}
			} else if (clause.type === "ElseClause") {
				this.visitStatements(clause.body);
				const curBB = this.builder.GetInsertBlock();
				if (curBB && !curBB.getTerminator()) {
					this.builder.CreateBr(mergeBB);
				}
			}
		}

		this.builder.SetInsertPoint(mergeBB);
	}

	private visitWhileStatement(stmt: ast.WhileStatement) {
		const loopCondBB = llvm.BasicBlock.Create(this.context, "loopcond", this.currentFunction!);
		const loopBodyBB = llvm.BasicBlock.Create(this.context, "loopbody", this.currentFunction!);
		const loopEndBB = llvm.BasicBlock.Create(this.context, "loopend", this.currentFunction!);

		this.builder.CreateBr(loopCondBB);
		this.builder.SetInsertPoint(loopCondBB);

		let condV = this.visitExpression(stmt.condition);
		if (condV.getType().isDoubleTy()) {
			condV = this.builder.CreateFCmpONE(condV, llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0), "whilecond");
		}
		this.builder.CreateCondBr(condV, loopBodyBB, loopEndBB);

		this.builder.SetInsertPoint(loopBodyBB);
		this.visitStatements(stmt.body);
		this.builder.CreateBr(loopCondBB);

		this.builder.SetInsertPoint(loopEndBB);
	}

	private visitForNumericStatement(stmt: ast.ForNumericStatement) {
		const varName = stmt.variable.name;

		const startVal = this.visitExpression(stmt.start);
		const endVal = this.visitExpression(stmt.end);
		const stepVal = stmt.step ? this.visitExpression(stmt.step) : llvm.ConstantFP.get(this.builder.getDoubleTy(), 1.0);

		const alloca = this.builder.CreateAlloca(this.builder.getDoubleTy(), null, varName);
		this.builder.CreateStore(startVal, alloca);

		const oldVar = this.namedValues.get(varName);
		this.namedValues.set(varName, alloca);

		const loopCondBB = llvm.BasicBlock.Create(this.context, "forcond", this.currentFunction!);
		const loopBodyBB = llvm.BasicBlock.Create(this.context, "forbody", this.currentFunction!);
		const loopEndBB = llvm.BasicBlock.Create(this.context, "forend", this.currentFunction!);

		this.builder.CreateBr(loopCondBB);
		this.builder.SetInsertPoint(loopCondBB);

		const curVal = this.builder.CreateLoad(this.builder.getDoubleTy(), alloca, varName);
		const condV = this.builder.CreateFCmpOLE(curVal, endVal, "loopcond");
		this.builder.CreateCondBr(condV, loopBodyBB, loopEndBB);

		this.builder.SetInsertPoint(loopBodyBB);
		this.visitStatements(stmt.body);

		// Reload current value, increment, store
		const curVal2 = this.builder.CreateLoad(this.builder.getDoubleTy(), alloca, "cur");
		const nextVal = this.builder.CreateFAdd(curVal2, stepVal, "nextvar");
		this.builder.CreateStore(nextVal, alloca);
		this.builder.CreateBr(loopCondBB);

		this.builder.SetInsertPoint(loopEndBB);

		if (oldVar) {
			this.namedValues.set(varName, oldVar);
		} else {
			this.namedValues.delete(varName);
		}
	}

	// ── Expressions ──

	private visitExpression(expr: ast.Expression): llvm.Value {
		switch (expr.type) {
			case "NumericLiteral":
				return llvm.ConstantFP.get(this.builder.getDoubleTy(), (expr as ast.NumericLiteral).value);
			case "BooleanLiteral":
				return llvm.ConstantInt.get(this.builder.getInt1Ty(), (expr as ast.BooleanLiteral).value ? 1 : 0);
			case "StringLiteral":
				return this.builder.CreateGlobalStringPtr((expr as ast.StringLiteral).raw.replace(/(^["']|["']$)/g, ""));
			case "Identifier": {
				const name = (expr as ast.Identifier).name;
				const value = this.namedValues.get(name);
				if (!value) {
					return llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0);
				}
				const type = value.getAllocatedType();
				return this.builder.CreateLoad(type, value, name);
			}
			case "BinaryExpression":
				return this.visitBinaryExpression(expr as ast.BinaryExpression);
			case "UnaryExpression":
				return this.visitUnaryExpression(expr as ast.UnaryExpression);
			case "CallExpression":
				return this.visitCallExpression(expr as ast.CallExpression);
			default:
				throw new Error(`Unhandled expression type: ${expr.type}`);
		}
	}

	private visitBinaryExpression(expr: ast.BinaryExpression): llvm.Value {
		const left = this.visitExpression(expr.left);
		const right = this.visitExpression(expr.right);

		if (left.getType().isDoubleTy() && right.getType().isDoubleTy()) {
			switch (expr.operator) {
				case "+":
					return this.builder.CreateFAdd(left, right, "addtmp");
				case "-":
					return this.builder.CreateFSub(left, right, "subtmp");
				case "*":
					return this.builder.CreateFMul(left, right, "multmp");
				case "/":
					return this.builder.CreateFDiv(left, right, "divtmp");
				case "%":
					return this.builder.CreateFRem(left, right, "modtmp");
				case "==":
					return this.builder.CreateFCmpOEQ(left, right, "eqtmp");
				case "~=":
					return this.builder.CreateFCmpONE(left, right, "netmp");
				case "<":
					return this.builder.CreateFCmpOLT(left, right, "lttmp");
				case "<=":
					return this.builder.CreateFCmpOLE(left, right, "letmp");
				case ">":
					return this.builder.CreateFCmpOGT(left, right, "gttmp");
				case ">=":
					return this.builder.CreateFCmpOGE(left, right, "getmp");
				case "^": {
					// Power operator — call llvm.pow.f64
					const powType = llvm.FunctionType.get(this.builder.getDoubleTy(), [this.builder.getDoubleTy(), this.builder.getDoubleTy()], false);
					let powFunc = this.module.getFunction("llvm.pow.f64");
					if (!powFunc) {
						powFunc = llvm.Function.Create(powType, llvm.Function.LinkageTypes.ExternalLinkage, "llvm.pow.f64", this.module);
					}
					return this.builder.CreateCall(powFunc, [left, right], "powtmp");
				}
				default:
					throw new Error(`Unhandled operator: ${expr.operator}`);
			}
		}

		throw new Error(`Binary operation on non-double types is not fully supported`);
	}

	private visitUnaryExpression(expr: ast.UnaryExpression): llvm.Value {
		const arg = this.visitExpression(expr.argument);
		switch (expr.operator) {
			case "-":
				return this.builder.CreateFNeg(arg, "negtmp");
			case "not":
				if (arg.getType().isDoubleTy()) {
					return this.builder.CreateFCmpOEQ(arg, llvm.ConstantFP.get(this.builder.getDoubleTy(), 0.0), "nottmp");
				}
				return this.builder.CreateNot(arg, "nottmp");
			default:
				throw new Error(`Unhandled unary operator: ${expr.operator}`);
		}
	}
}
