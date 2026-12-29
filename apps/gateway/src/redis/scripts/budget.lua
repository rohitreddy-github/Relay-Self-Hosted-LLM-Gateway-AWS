-- Spending counters in micro-USD.
--
-- ARGV[1] is the amount, followed by a budget and a lifetime in seconds for each key.
-- A budget of -1 adds the amount without a check.
--
-- Returns 0 when the amount was added to every counter, or the position of the first counter
-- whose budget it would exceed. In that case nothing is added.
local amount = tonumber(ARGV[1])

for i, key in ipairs(KEYS) do
  local budget = tonumber(ARGV[i * 2])
  local spent = tonumber(redis.call('GET', key) or '0')
  if budget >= 0 and spent + amount > budget then
    return i
  end
end

for i, key in ipairs(KEYS) do
  redis.call('INCRBY', key, ARGV[1])
  redis.call('EXPIRE', key, ARGV[i * 2 + 1])
end
return 0
