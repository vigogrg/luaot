-- Sum benchmark: compute sum of 1..N iteratively
local N = 10000000
local sum = 0
for i = 1, N, 1 do
	sum = sum + i
end
print(sum)
