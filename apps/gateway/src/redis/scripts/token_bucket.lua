-- Token buckets that refill continuously, by their full capacity every minute.
--
-- ARGV[1] is "take" or "settle", followed by a capacity and an amount for each key.
--   take:   removes the amounts from all buckets, or from none if one has too little.
--   settle: corrects an earlier estimate. A positive amount is charged even if the bucket goes
--           below zero, a negative amount is given back.
--
-- Returns { allowed, remaining and wait for each key }. The wait is the number of milliseconds
-- until a refused amount fits, and otherwise until the bucket is full again.
local WINDOW_MS = 60000
local mode = ARGV[1]
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)

local buckets = {}
local allowed = 1
for i, key in ipairs(KEYS) do
  local capacity = tonumber(ARGV[i * 2])
  local amount = tonumber(ARGV[i * 2 + 1])
  local state = redis.call('HMGET', key, 'level', 'at')
  -- A missing bucket is a full one.
  local level = tonumber(state[1] or capacity)
  local elapsed = math.max(0, now - tonumber(state[2] or now))
  level = math.min(capacity, level + elapsed * capacity / WINDOW_MS)
  if mode == 'take' and level < amount then
    allowed = 0
  end
  buckets[i] = { key = key, capacity = capacity, amount = amount, level = level }
end

local result = { allowed }
for _, bucket in ipairs(buckets) do
  local per_ms = bucket.capacity / WINDOW_MS
  local wait
  if allowed == 1 then
    bucket.level = math.min(bucket.capacity, bucket.level - bucket.amount)
    wait = (bucket.capacity - bucket.level) / per_ms
    redis.call('HSET', bucket.key, 'level', string.format('%.6f', bucket.level), 'at', now)
    -- By then the bucket is full, which is the same as missing.
    redis.call('PEXPIRE', bucket.key, math.ceil(wait) + 1000)
  else
    wait = math.max(0, bucket.amount - bucket.level) / per_ms
  end
  result[#result + 1] = math.max(0, math.floor(bucket.level))
  result[#result + 1] = math.ceil(wait)
end
return result
