#ifndef LUAOT_RUNTIME_H
#define LUAOT_RUNTIME_H

#include <stdint.h>

typedef enum {
    LUA_TNIL = 0,
    LUA_TNUMBER,
    LUA_TSTRING,
    LUA_TBOOLEAN,
    LUA_TTABLE,
} LuaType;

typedef struct LuaValue {
    LuaType type;
    union {
        double number;
        const char* string;
        int boolean;
        void* table;
    } data;
} LuaValue;

void luaot_nil(LuaValue* out);
void luaot_number(LuaValue* out, double n);
void luaot_string(LuaValue* out, const char* s);
void luaot_boolean(LuaValue* out, int b);

void luaot_add(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_sub(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_mul(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_div(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_mod(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_pow(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_neg(LuaValue* out, LuaValue* a);
void luaot_not(LuaValue* out, LuaValue* a);

void luaot_eq(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_neq(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_lt(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_le(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_gt(LuaValue* out, LuaValue* a, LuaValue* b);
void luaot_ge(LuaValue* out, LuaValue* a, LuaValue* b);

void luaot_concat(LuaValue* out, LuaValue* a, LuaValue* b);

void luaot_print(LuaValue* args, int nargs);
void luaot_tostring(LuaValue* out, LuaValue* val);
void luaot_tonumber(LuaValue* out, LuaValue* val);
void luaot_clock(LuaValue* out);

void luaot_table_new(LuaValue* out);
void luaot_table_get(LuaValue* out, LuaValue* table, LuaValue* key);
void luaot_table_set(LuaValue* table, LuaValue* key, LuaValue* value);

int luaot_is_truthy(LuaValue* val);

void luaot_len(LuaValue* out, LuaValue* val);
void luaot_math_floor(LuaValue* out, LuaValue* val);
void luaot_math_pi(LuaValue* out);

#endif
