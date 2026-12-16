#!/bin/sh
# Records the WSL relay's poll/read/wait/shutdown calls in the kernel's ring buffer.
uname -r; nproc
mountpoint -q /sys/kernel/tracing || mount -t tracefs tracefs /sys/kernel/tracing
cd /sys/kernel/tracing || exit 0
ls events/syscalls >/dev/null 2>&1 || { echo "TRACING: no syscall events"; ls events | head -50; exit 0; }
echo 40000 > buffer_size_kb
for e in sys_enter_poll sys_exit_poll sys_enter_read sys_exit_read sys_enter_wait4 sys_exit_wait4 sys_enter_shutdown sys_enter_write sys_exit_write; do
  case $e in *write) who='comm ~ "Relay*" || comm == "sh"';; *) who='comm ~ "Relay*"';; esac
  echo "$who" > events/syscalls/$e/filter && echo 1 > events/syscalls/$e/enable
done
echo 'comm == "sh"' > events/sched/sched_process_exit/filter; echo 1 > events/sched/sched_process_exit/enable
echo 1 > tracing_on; echo "TRACING: on"
