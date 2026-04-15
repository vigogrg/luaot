#include "runtime.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <time.h>
#include <stdint.h>

#define TABLE_INIT_CAPACITY 64
#define ARRAY_INIT_CAPACITY 16
#define HOT __attribute__((always_inline)) inline
#define LIKELY(x) __builtin_expect(!!(x), 1)
#define UNLIKELY(x) __builtin_expect(!!(x), 0)

typedef struct TableEntry {
    LuaValue key;
    LuaValue value;
    struct TableEntry* next;
} TableEntry;

typedef struct LuaTable {
    LuaValue* array;
    int array_capacity;
    TableEntry** buckets;
    int hash_capacity;
    int hash_size;
} LuaTable;

static HOT unsigned int hash_string(const char* restrict str) {
    unsigned int hash = 5381;
    int c;
    while ((c = *str++))
        hash = ((hash << 5) + hash) + c;
    return hash;
}

static HOT unsigned int luaot_hash(const LuaValue* restrict val) {
    if (val->type == LUA_TNUMBER) {
        union { double d; unsigned long long int i; } u;
        u.d = val->data.number;
        return (unsigned int)(u.i ^ (u.i >> 32));
    }
    if (val->type == LUA_TSTRING) return hash_string(val->data.string);
    if (val->type == LUA_TBOOLEAN) return val->data.boolean ? 1 : 0;
    if (val->type == LUA_TNIL) return 0;
    return (unsigned int)((uintptr_t)val->data.table >> 3);
}

static HOT int luaot_val_eq(const LuaValue* restrict a, const LuaValue* restrict b) {
    if (a->type != b->type) return 0;
    switch (a->type) {
        case LUA_TNUMBER: return a->data.number == b->data.number;
        case LUA_TSTRING: return strcmp(a->data.string, b->data.string) == 0;
        case LUA_TBOOLEAN: return a->data.boolean == b->data.boolean;
        case LUA_TNIL: return 1;
        default: return a->data.table == b->data.table;
    }
}

static HOT int is_array_index(double n, int* idx_out) {
    int i = (int)n;
    if ((double)i == n && i >= 1) {
        *idx_out = i;
        return 1;
    }
    return 0;
}

HOT void luaot_nil(LuaValue* restrict out) {
    out->type = LUA_TNIL;
    out->data.number = 0;
}

HOT void luaot_number(LuaValue* restrict out, double n) {
    out->type = LUA_TNUMBER;
    out->data.number = n;
}

HOT void luaot_string(LuaValue* restrict out, const char* s) {
    out->type = LUA_TSTRING;
    out->data.string = s;
}

HOT void luaot_boolean(LuaValue* restrict out, int b) {
    out->type = LUA_TBOOLEAN;
    out->data.boolean = b;
}

static HOT double to_number(const LuaValue* restrict a) {
    if (LIKELY(a->type == LUA_TNUMBER)) return a->data.number;
    if (a->type == LUA_TSTRING) return atof(a->data.string);
    return 0.0;
}

HOT int luaot_is_truthy(const LuaValue* restrict val) {
    if (val->type == LUA_TNIL) return 0;
    if (val->type == LUA_TBOOLEAN) return val->data.boolean;
    return 1;
}

HOT void luaot_add(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_number(out, to_number(a) + to_number(b)); }
HOT void luaot_sub(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_number(out, to_number(a) - to_number(b)); }
HOT void luaot_mul(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_number(out, to_number(a) * to_number(b)); }
HOT void luaot_div(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_number(out, to_number(a) / to_number(b)); }
HOT void luaot_mod(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_number(out, fmod(to_number(a), to_number(b))); }
HOT void luaot_pow(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_number(out, pow(to_number(a), to_number(b))); }
HOT void luaot_neg(LuaValue* restrict out, const LuaValue* restrict a) { luaot_number(out, -to_number(a)); }
HOT void luaot_not(LuaValue* restrict out, const LuaValue* restrict a) { luaot_boolean(out, !luaot_is_truthy(a)); }

HOT void luaot_eq(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) {
    luaot_boolean(out, luaot_val_eq(a, b));
}
HOT void luaot_neq(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) {
    luaot_boolean(out, !luaot_val_eq(a, b));
}
HOT void luaot_lt(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) {
    if (LIKELY(a->type == LUA_TNUMBER && b->type == LUA_TNUMBER))
        { luaot_boolean(out, a->data.number < b->data.number); return; }
    if (a->type == LUA_TSTRING && b->type == LUA_TSTRING)
        { luaot_boolean(out, strcmp(a->data.string, b->data.string) < 0); return; }
    luaot_boolean(out, 0);
}
HOT void luaot_le(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) {
    if (LIKELY(a->type == LUA_TNUMBER && b->type == LUA_TNUMBER))
        { luaot_boolean(out, a->data.number <= b->data.number); return; }
    if (a->type == LUA_TSTRING && b->type == LUA_TSTRING)
        { luaot_boolean(out, strcmp(a->data.string, b->data.string) <= 0); return; }
    luaot_boolean(out, 0);
}
HOT void luaot_gt(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_lt(out, b, a); }
HOT void luaot_ge(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) { luaot_le(out, b, a); }

#define NUM_CACHED_STRINGS 100000
static char* int_string_cache[NUM_CACHED_STRINGS] = {NULL};

static const char* value_to_cstr(const LuaValue* restrict val) {
    if (val->type == LUA_TSTRING) return val->data.string;
    if (val->type == LUA_TNUMBER) {
        double d = val->data.number;
        int i = (int)d;
        // Fast path for common loop indices (0 to 100k)
        if (d == (double)i && i >= 0 && i < NUM_CACHED_STRINGS) {
            if (UNLIKELY(int_string_cache[i] == NULL)) {
                char* buf = (char*)malloc(16);
                snprintf(buf, 16, "%d", i);
                int_string_cache[i] = buf;
            }
            return int_string_cache[i];
        }
        
        char* buf = (char*)malloc(64);
        snprintf(buf, 64, "%.14g", d);
        return buf;
    }
    if (val->type == LUA_TBOOLEAN) return val->data.boolean ? "true" : "false";
    if (val->type == LUA_TNIL) return "nil";
    return "table";
}

void luaot_concat(LuaValue* restrict out, const LuaValue* restrict a, const LuaValue* restrict b) {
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

void luaot_print(const LuaValue* args, int nargs) {
    for (int i = 0; i < nargs; i++) {
        if (i > 0) putchar('\t');
        fputs(value_to_cstr(&args[i]), stdout);
    }
    putchar('\n');
}

void luaot_tostring(LuaValue* restrict out, const LuaValue* restrict val) {
    luaot_string(out, value_to_cstr(val));
}

void luaot_tonumber(LuaValue* restrict out, const LuaValue* restrict val) {
    luaot_number(out, to_number(val));
}

void luaot_clock(LuaValue* restrict out) {
    luaot_number(out, (double)clock() / CLOCKS_PER_SEC);
}

void luaot_table_new(LuaValue* restrict out) {
    LuaTable* t = (LuaTable*)calloc(1, sizeof(LuaTable));

    t->array_capacity = ARRAY_INIT_CAPACITY;
    t->array = (LuaValue*)calloc(t->array_capacity, sizeof(LuaValue));
    for (int i = 0; i < t->array_capacity; i++) {
        luaot_nil(&t->array[i]);
    }

    t->hash_capacity = TABLE_INIT_CAPACITY;
    t->hash_size = 0;
    t->buckets = (TableEntry**)calloc(t->hash_capacity, sizeof(TableEntry*));

    out->type = LUA_TTABLE;
    out->data.table = t;
}

static void table_rehash(LuaTable* t) {
    int new_cap = t->hash_capacity * 2;
    TableEntry** new_buckets = (TableEntry**)calloc(new_cap, sizeof(TableEntry*));
    for (int i = 0; i < t->hash_capacity; i++) {
        TableEntry* entry = t->buckets[i];
        while (entry) {
            TableEntry* next = entry->next;
            unsigned int h = luaot_hash(&entry->key) % new_cap;
            entry->next = new_buckets[h];
            new_buckets[h] = entry;
            entry = next;
        }
    }
    free(t->buckets);
    t->buckets = new_buckets;
    t->hash_capacity = new_cap;
}

static void table_grow_array(LuaTable* t, int min_cap) {
    int new_cap = t->array_capacity * 2;
    if (new_cap < min_cap) new_cap = min_cap;
    
    LuaValue* new_array = (LuaValue*)realloc(t->array, new_cap * sizeof(LuaValue));
    for (int i = t->array_capacity; i < new_cap; i++) {
        luaot_nil(&new_array[i]);
    }
    t->array = new_array;
    t->array_capacity = new_cap;
}

void luaot_table_set(LuaValue* restrict table, LuaValue* restrict key, LuaValue* restrict value) {
    if (UNLIKELY(table->type != LUA_TTABLE)) return;
    LuaTable* t = (LuaTable*)table->data.table;

    // Fast path: Array part
    if (key->type == LUA_TNUMBER) {
        int idx;
        if (is_array_index(key->data.number, &idx)) {
            if (idx <= t->array_capacity) {
                t->array[idx - 1] = *value;
                return;
            } else if (idx <= t->array_capacity * 2) {
                // Grow array if within a reasonable gap
                table_grow_array(t, idx);
                t->array[idx - 1] = *value;
                return;
            }
        }
    }

    unsigned int h = luaot_hash(key) % t->hash_capacity;
    TableEntry* entry = t->buckets[h];
    
    while (entry) {
        if (luaot_val_eq(&entry->key, key)) {
            entry->value = *value;
            return;
        }
        entry = entry->next;
    }

    if (UNLIKELY(t->hash_size >= t->hash_capacity * 3 / 4)) {
        table_rehash(t);
        h = luaot_hash(key) % t->hash_capacity;
    }

    TableEntry* new_entry = (TableEntry*)malloc(sizeof(TableEntry));
    new_entry->key = *key;
    if (key->type == LUA_TSTRING) {
        new_entry->key.data.string = strdup(key->data.string);
    }
    new_entry->value = *value;
    new_entry->next = t->buckets[h];
    t->buckets[h] = new_entry;
    t->hash_size++;
}

void luaot_table_get(LuaValue* restrict out, LuaValue* restrict table, LuaValue* restrict key) {
    if (UNLIKELY(table->type != LUA_TTABLE)) { luaot_nil(out); return; }
    LuaTable* t = (LuaTable*)table->data.table;

    // Fast path: Array part
    if (LIKELY(key->type == LUA_TNUMBER)) {
        int idx;
        if (is_array_index(key->data.number, &idx)) {
            if (idx <= t->array_capacity) {
                *out = t->array[idx - 1];
                return;
            }
        }
    }

    unsigned int h = luaot_hash(key) % t->hash_capacity;
    TableEntry* entry = t->buckets[h];

    while (entry) {
        if (luaot_val_eq(&entry->key, key)) {
            *out = entry->value;
            return;
        }
        entry = entry->next;
    }
    luaot_nil(out);
}

HOT void luaot_len(LuaValue* restrict out, const LuaValue* restrict val) {
    if (val->type == LUA_TSTRING) {
        luaot_number(out, (double)strlen(val->data.string));
        return;
    }
    if (val->type == LUA_TTABLE) {
        LuaTable* t = (LuaTable*)val->data.table;
        int len = 0;
        for (int i = 0; i < t->array_capacity; i++) {
            if (t->array[i].type != LUA_TNIL) {
                len = i + 1;
            } else {
                break;
            }
        }
        luaot_number(out, (double)len);
        return;
    }
    luaot_number(out, 0);
}

HOT void luaot_math_floor(LuaValue* restrict out, const LuaValue* restrict val) {
    luaot_number(out, floor(to_number(val)));
}

HOT void luaot_math_pi(LuaValue* restrict out) {
    luaot_number(out, 3.14159265358979323846);
}
