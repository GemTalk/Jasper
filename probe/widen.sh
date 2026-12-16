#!/bin/sh
# Slows tty_poll for the WSL relay only. The relay's poll checks stdout, stderr, the pty, interop,
# then "a child ended", so this stretches the time between the stdout check and the ended check.
cd /sys/kernel/tracing || exit 1
grep -wE "tty_poll|do_sys_poll" available_filter_functions /proc/kallsyms | head -4
n=${1:-200}; i=0
while [ $i -lt $n ]; do
  echo "p:widen/t$i tty_poll" >> kprobe_events || { echo "WIDEN: no kprobes"; exit 1; }
  echo 'comm ~ "Relay*"' > events/widen/t$i/filter
  i=$((i+1))
done
mkdir -p instances/w; echo 64 > instances/w/buffer_size_kb
i=0; while [ $i -lt $n ]; do
  echo 'comm ~ "Relay*"' > instances/w/events/widen/t$i/filter
  echo 'stacktrace if comm ~ "Relay*"' > instances/w/events/widen/t$i/trigger
  echo 1 > instances/w/events/widen/t$i/enable
  i=$((i+1))
done
echo "WIDEN: on, $n probes"
