import { parse } from "luaparse";
import type { Chunk, Options } from "luaparse";

export function parseLua(code: string): Chunk {
	const options: Partial<Options> = {
		luaVersion: "5.1",
		locations: true,
		ranges: true,
	};
	return parse(code, options);
}
