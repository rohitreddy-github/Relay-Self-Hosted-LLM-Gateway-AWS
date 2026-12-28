-- Raises a counter by ARGV[1] and returns the old and the new value.
local before = tonumber(redis.call('GET', KEYS[1]) or '0')
local after = redis.call('INCRBY', KEYS[1], ARGV[1])
return { before, after }
