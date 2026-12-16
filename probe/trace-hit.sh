#!/bin/sh
# The relay's last calls for command $1 (its pid inside the distro), with what "sh" did meanwhile.
T=/sys/kernel/tracing/trace
echo 0 > /sys/kernel/tracing/tracing_on
cp $T /tmp/p/t.$1
echo 1 > /sys/kernel/tracing/tracing_on
grep -F "Relay($1)-" /tmp/p/t.$1 > /tmp/p/r.$1
echo "relay lines: $(wc -l < /tmp/p/r.$1)"
t1=$(grep -E 'sys_shutdown\(' /tmp/p/r.$1 | head -1 | sed -E 's/.* ([0-9]+\.[0-9]+): .*/\1/')
[ -n "$t1" ] || { tail -40 /tmp/p/r.$1; exit 0; }
awk -v t1="$t1" '{ t=0; for(i=1;i<=NF;i++) if($i ~ /^[0-9]+\.[0-9]+:$/){t=$i+0; break} if (t>=t1-0.006 && t<=t1+0.0005) print }' /tmp/p/t.$1 | grep -E "Relay\($1\)-|sh-" | grep -vE 'sh-.*sys_read' | tail -50
rm -f /tmp/p/t.$1
