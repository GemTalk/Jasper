#!/bin/sh
# Prints the relay's last calls before it reported the exit of command $1 (the pid inside the distro),
# with what every "sh" did in the same stretch of time.
sleep 0.3
T=/sys/kernel/tracing/trace
grep -F "Relay($1)-" $T > /tmp/p/r.$1
end=$(grep -F sys_enter_shutdown /tmp/p/r.$1 | head -1); [ -n "$end" ] || end=$(grep 'sys_shutdown' /tmp/p/r.$1 | head -1)
t1=$(echo "$end" | sed -E 's/.* ([0-9]+\.[0-9]+): .*/\1/')
awk -v t1="$t1" '{ for(i=1;i<=NF;i++) if($i ~ /^[0-9]+\.[0-9]+:$/){t=$i+0; break} if (t>=t1-0.004 && t<=t1+0.0005) print }' $T | grep -E "Relay\($1\)-|sh-" | tail -60
