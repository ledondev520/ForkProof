"""Keep the outer workstation alive for cleanup. No automatic extension or restart."""
import datetime as dt
import os
import signal
import subprocess
import sys
import time


def run(cutoff, cmd):
    end = dt.datetime.fromisoformat(cutoff.replace('Z','+00:00')).timestamp()
    # Reserve 15 minutes for exporting evidence and checking teardown.
    remaining = end - 900 - time.time()
    if remaining <= 0:
        return 1
    proc = subprocess.Popen(cmd, start_new_session=True)
    try:
        return proc.wait(timeout=remaining)
    except (subprocess.TimeoutExpired, KeyboardInterrupt):
        return 1
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=60)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
                proc.wait()


if __name__ == '__main__':
    def interrupt(*_):
        raise KeyboardInterrupt
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGHUP, interrupt)
    sys.exit(run(sys.argv[1],sys.argv[2:]))
