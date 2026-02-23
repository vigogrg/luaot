-- Nested loop benchmark: matrix multiplication style computation
local N = 500
local sum = 0
for i = 1, N, 1 do
	for j = 1, N, 1 do
		sum = sum + i * j
	end
end
print(sum)
