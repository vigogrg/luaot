#include "runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>

#define TABLE_INIT_CAPACITY 64

typedef struct TableEntry {
    char* key;
    LuaValue value;
    struct TableEntry* next;
} TableEntry;

typedef struct LuaTable {
    TableEntry** buckets;
    int capacity;
    int size;
} LuaTable;

static unsigned int hash_string(const char* str, int capacity) {
    unsigned int hash = 5381;
    int c;
    while ((c = *str++))
        hash = ((hash << 5) + hash) + c;
    return hash % capacity;
}

void luaot_nil(LuaValue* out) {
    out->type = LUA_TNIL;
    out->data.number = 0;
}

void luaot_number(LuaValue* out, double n) {
    out->type = LUA_TNUMBER;
    out->data.number = n;
}

void luaot_string(LuaValue* out, const char* s) {
    out->type = LUA_TSTRING;
    out->data.string = s;
}

void luaot_boolean(LuaValue* out, int b) {
    out->type = LUA_TBOOLEAN;
    out->data.boolean = b;
}

static double to_number(LuaValue* a) {
    if (a->type == LUA_TNUMBER) return a->data.number;
    if (a->type == LUA_TSTRING) return atof(a->data.string);
    return 0.0;
}

int luaot_is_truthy(LuaValue* val) {
    if (val->type == LUA_TNIL) return 0;
    if (val->type == LUA_TBOOLEAN) return val->data.boolean;
    return 1;
}

void luaot_add(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_number(out, to_number(a) + to_number(b)); }
void luaot_sub(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_number(out, to_number(a) - to_number(b)); }
void luaot_mul(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_number(out, to_number(a) * to_number(b)); }
void luaot_div(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_number(out, to_number(a) / to_number(b)); }
void luaot_mod(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_number(out, fmod(to_number(a), to_number(b))); }
void luaot_pow(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_number(out, pow(to_number(a), to_number(b))); }
void luaot_neg(LuaValue* out, LuaValue* a) { luaot_number(out, -to_number(a)); }
void luaot_not(LuaValue* out, LuaValue* a) { luaot_boolean(out, !luaot_is_truthy(a)); }

void luaot_eq(LuaValue* out, LuaValue* a, LuaValue* b) {
    if (a->type != b->type) { luaot_boolean(out, 0); return; }
    switch (a->type) {
        case LUA_TNUMBER:  luaot_boolean(out, a->data.number == b->data.number); return;
        case LUA_TSTRING:  luaot_boolean(out, strcmp(a->data.string, b->data.string) == 0); return;
        case LUA_TBOOLEAN: luaot_boolean(out, a->data.boolean == b->data.boolean); return;
        case LUA_TNIL:     luaot_boolean(out, 1); return;
        default:           luaot_boolean(out, a->data.table == b->data.table); return;
    }
}
void luaot_neq(LuaValue* out, LuaValue* a, LuaValue* b) {
    luaot_eq(out, a, b);
    luaot_boolean(out, !out->data.boolean);
}
void luaot_lt(LuaValue* out, LuaValue* a, LuaValue* b) {
    if (a->type == LUA_TNUMBER && b->type == LUA_TNUMBER)
        { luaot_boolean(out, a->data.number < b->data.number); return; }
    if (a->type == LUA_TSTRING && b->type == LUA_TSTRING)
        { luaot_boolean(out, strcmp(a->data.string, b->data.string) < 0); return; }
    luaot_boolean(out, 0);
}
void luaot_le(LuaValue* out, LuaValue* a, LuaValue* b) {
    if (a->type == LUA_TNUMBER && b->type == LUA_TNUMBER)
        { luaot_boolean(out, a->data.number <= b->data.number); return; }
    if (a->type == LUA_TSTRING && b->type == LUA_TSTRING)
        { luaot_boolean(out, strcmp(a->data.string, b->data.string) <= 0); return; }
    luaot_boolean(out, 0);
}
void luaot_gt(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_lt(out, b, a); }
void luaot_ge(LuaValue* out, LuaValue* a, LuaValue* b) { luaot_le(out, b, a); }

static const char* value_to_cstr(LuaValue* val) {
    if (val->type == LUA_TSTRING) return val->data.string;
    if (val->type == LUA_TNUMBER) {
        char* buf = (char*)malloc(64);
        snprintf(buf, 64, "%.14g", val->data.number);
        return buf;
    }
    if (val->type == LUA_TBOOLEAN) return val->data.boolean ? "true" : "false";
    if (val->type == LUA_TNIL) return "nil";
    return "table";
}

void luaot_concat(LuaValue* out, LuaValue* a, LuaValue* b) {
    const char* sa = value_to_cstr(a);
    const char* sb = value_to_cstr(b);
    size_t la = strlen(sa);
    size_t lb = strlen(sb);
    char* result = (char*)malloc(la + lb + 1);
    memcpy(result, sa, la);
    memcpy(result + la, sb, lb);
    result[la + lb] = '\0';
    luaot_string(out, result);
}

void luaot_print(LuaValue* args, int nargs) {
    for (int i = 0; i < nargs; i++) {
        if (i > 0) putchar('\t');
        fputs(value_to_cstr(&args[i]), stdout);
    }
    putchar('\n');
}

void luaot_tostring(LuaValue* out, LuaValue* val) {
    luaot_string(out, value_to_cstr(val));
}

void luaot_tonumber(LuaValue* out, LuaValue* val) {
    luaot_number(out, to_number(val));
}

void luaot_clock(LuaValue* out) {
    luaot_number(out, (double)clock() / CLOCKS_PER_SEC);
}

void luaot_table_new(LuaValue* out) {
    LuaTable* t = (LuaTable*)calloc(1, sizeof(LuaTable));
    t->capacity = TABLE_INIT_CAPACITY;
    t->size = 0;
    t->buckets = (TableEntry**)calloc(t->capacity, sizeof(TableEntry*));
    out->type = LUA_TTABLE;
    out->data.table = t;
}

static void table_resize(LuaTable* t) {
    int new_cap = t->capacity * 2;
    TableEntry** new_buckets = (TableEntry**)calloc(new_cap, sizeof(TableEntry*));
    for (int i = 0; i < t->capacity; i++) {
        TableEntry* entry = t->buckets[i];
        while (entry) {
            TableEntry* next = entry->next;
            unsigned int h = hash_string(entry->key, new_cap);
            entry->next = new_buckets[h];
            new_buckets[h] = entry;
            entry = next;
        }
    }
    free(t->buckets);
    t->buckets = new_buckets;
    t->capacity = new_cap;
}

void luaot_table_set(LuaValue* table, LuaValue* key, LuaValue* value) {
    if (table->type != LUA_TTABLE) return;
    LuaTable* t = (LuaTable*)table->data.table;
    const char* skey = value_to_cstr(key);
    unsigned int h = hash_string(skey, t->capacity);

    TableEntry* entry = t->buckets[h];
    while (entry) {
        if (strcmp(entry->key, skey) == 0) {
            entry->value = *value;
            return;
        }
        entry = entry->next;
    }

    if (t->size >= t->capacity * 3 / 4) {
        table_resize(t);
        h = hash_string(skey, t->capacity);
    }

    TableEntry* new_entry = (TableEntry*)malloc(sizeof(TableEntry));
    new_entry->key = strdup(skey);
    new_entry->value = *value;
    new_entry->next = t->buckets[h];
    t->buckets[h] = new_entry;
    t->size++;
}

void luaot_table_get(LuaValue* out, LuaValue* table, LuaValue* key) {
    if (table->type != LUA_TTABLE) { luaot_nil(out); return; }
    LuaTable* t = (LuaTable*)table->data.table;
    const char* skey = value_to_cstr(key);
    unsigned int h = hash_string(skey, t->capacity);

    TableEntry* entry = t->buckets[h];
    while (entry) {
        if (strcmp(entry->key, skey) == 0) {
            *out = entry->value;
            return;
        }
        entry = entry->next;
    }
    luaot_nil(out);
}

void luaot_len(LuaValue* out, LuaValue* val) {
    if (val->type == LUA_TSTRING) {
        luaot_number(out, (double)strlen(val->data.string));
        return;
    }
    if (val->type == LUA_TTABLE) {
        LuaTable* t = (LuaTable*)val->data.table;
        luaot_number(out, (double)t->size);
        return;
    }
    luaot_number(out, 0);
}

void luaot_math_floor(LuaValue* out, LuaValue* val) {
    luaot_number(out, floor(to_number(val)));
}

void luaot_math_pi(LuaValue* out) {
    luaot_number(out, 3.14159265358979323846);
}
