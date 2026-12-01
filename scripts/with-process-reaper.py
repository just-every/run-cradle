"""Run a command as a child subreaper on Linux containers without a reaping init."""

import ctypes
import os
import signal
import subprocess
import sys


PR_SET_CHILD_SUBREAPER = 36


def main(command):
    if not command or sys.platform != "linux":
        sys.exit("Usage on Linux: python3 scripts/with-process-reaper.py COMMAND [ARG ...]")

    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0):
        raise OSError(ctypes.get_errno(), "Could not enable Linux child reaping")

    child = subprocess.Popen(command)

    def forward(signum, _frame):
        child.send_signal(signum)

    for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(signum, forward)

    while True:
        try:
            pid, status = os.wait()
        except ChildProcessError:
            break
        if pid == child.pid:
            child.returncode = os.waitstatus_to_exitcode(status)

    result = child.returncode
    return 128 - result if result < 0 else result


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
