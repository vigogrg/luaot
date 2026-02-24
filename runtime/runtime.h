#ifndef LUAOT_RUNTIME_H
#define LUAOT_RUNTIME_H

typedef enum {
    LUA_TNIL = 0,
    LUA_TNUMBER = 1,
    LUA_TSTRING = 2,
    LUA_TBOOLEAN = 3,
    LUA_TTABLE = 4,
} LuaType;

typedef struct LuaValue {
    LuaType type;
    int _pad;
    union {
        double number;
        const char* string;
        int boolean;
        void* table;
    } data;
} LuaValue;

// Value constructors
void luaot_nil(LuaValue* restrict out);
void luaot_number(LuaValue* restrict out, double n);
void luaot_string(LuaValue* restrict out, const char* s);
void luaot_boolean(LuaValue* restrict out, int b);

// Truthiness
int luaot_is_truthy(const LuaValue* restrict val);

// Arithmetic
void luaot_add(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_sub(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_mul(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_div(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_mod(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_pow(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_neg(LuaValue* restrict out, const LuaValue* restrict a);
void luaot_not(LuaValue* restrict out, const LuaValue* restrict a);

// Comparison
void luaot_eq(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_neq(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_lt(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_le(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_gt(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_ge(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);

// String / IO
void luaot_concat(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b);
void luaot_print(const LuaValue* args, int nargs);
void luaot_tostring(LuaValue* restrict out, const LuaValue* restrict val);
void luaot_tonumber(LuaValue* restrict out, const LuaValue* restrict val);
void luaot_clock(LuaValue* restrict out);

// Table
void luaot_table_new(LuaValue* restrict out);
void luaot_table_get(LuaValue* restrict out, LuaValue* restrict table, LuaValue* restrict key);
void luaot_table_set(LuaValue* restrict table, LuaValue* restrict key, LuaValue* restrict value);

// Math / Misc
void luaot_len(LuaValue* restrict out, const LuaValue* restrict val);
void luaot_math_floor(LuaValue* restrict out, const LuaValue* restrict val);
void luaot_math_pi(LuaValue* restrict out);

#endif
