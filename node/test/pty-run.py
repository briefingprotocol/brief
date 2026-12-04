"""Runs a command in a pseudo-terminal of the given size for test/cli.test.ts, under a stand-in for
the shell it would be typed into. What the command writes goes to standard output as it arrives;
what comes on standard input is typed into the terminal (so \\x03 is Ctrl-C). Standard error gets
the command's pid as a line of JSON as it starts, and when it ends, as the last line: how it ended,
the terminal's echo and canonical flags then, and `leftover`, what was typed but still unread once
it had ended, which the shell would read as its next command line. Typed input this runner still
held when the command ended never reached the terminal, so it is unread too: `leftover` then ends
with a note of how many bytes, never the bytes, so a test that expects nothing left fails.
Usage: pty-run.py <columns> <rows> <program> [args...]"""
import fcntl, json, os, pty, resource, select, signal, struct, sys, termios, time

columns = int(sys.argv[1])
rows = int(sys.argv[2])
argv = sys.argv[3:]
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))
report_r, report_w = os.pipe()
ack_r, ack_w = os.pipe()
shell = os.fork()
if shell == 0:
    # The shell: the session leader, which outlives the command, as a real one does, so the terminal
    # can still be read once the command has ended.
    os.close(master)
    os.close(report_r)
    os.close(ack_w)
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    keys = (signal.SIGINT, signal.SIGQUIT, signal.SIGTSTP)
    # The keys that send signals reach the command, not the shell.
    for key in keys:
        signal.signal(key, signal.SIG_IGN)
    pid = os.fork()
    if pid == 0:
        for key in keys:
            signal.signal(key, signal.SIG_DFL)
        for fd in (0, 1, 2):
            os.dup2(slave, fd)
        os.close(slave)
        os.close(report_w)
        os.close(ack_r)
        os.execv(argv[0], argv)
    os.write(report_w, (json.dumps({"pid": pid}) + "\n").encode())
    _, status = os.waitpid(pid, 0)
    # The runner stops typing and says so before the terminal is read, so every byte it typed is
    # either in the terminal's queue below or counted by the runner as never sent.
    os.write(report_w, (json.dumps({"ended": True}) + "\n").encode())
    os.read(ack_r, 1)
    attributes = termios.tcgetattr(slave)
    lflag = attributes[3]
    # Everything still queued, a line not ended included: out of canonical mode it can all be read.
    reading = list(attributes)
    reading[3] = lflag & ~(termios.ICANON | termios.ECHO)
    reading[6] = list(attributes[6])
    reading[6][termios.VMIN] = 0
    reading[6][termios.VTIME] = 0
    termios.tcsetattr(slave, termios.TCSANOW, reading)
    leftover = b""
    while True:
        chunk = os.read(slave, 4096)
        if not chunk:
            break
        leftover += chunk
    os.write(report_w, (json.dumps({
        "exit": os.WEXITSTATUS(status) if os.WIFEXITED(status) else None,
        "signal": os.WTERMSIG(status) if os.WIFSIGNALED(status) else None,
        "after": {"echo": bool(lflag & termios.ECHO), "icanon": bool(lflag & termios.ICANON)},
        "leftover": leftover.decode("latin1"),
    }) + "\n").encode())
    os._exit(0)
os.close(slave)
os.close(report_w)
os.close(ack_r)

# Typed input waits here until the terminal takes it. A write that blocked could deadlock: a command
# busy drawing (a QR code) blocks on output this loop no longer reads, while the terminal's input
# queue, about 1 KiB, is full of a paste (a credential is 1,797 characters) the command can't read.
os.set_blocking(master, False)
typed = b""
unsent = None
report = b""
reading = [master, 0, report_r]
ended = None
while True:
    ready, writable, _ = select.select(reading, [master] if typed and master in reading else [], [], 0.05)
    if master in writable:
        try:
            typed = typed[os.write(master, typed):]
        except BlockingIOError:
            pass
        except OSError:
            typed = b""
    if master in ready:
        try:
            data = os.read(master, 65536)
        except BlockingIOError:
            continue
        except OSError:
            data = b""
        if data:
            sys.stdout.buffer.write(data)
            sys.stdout.buffer.flush()
        else:
            reading.remove(master)
    if 0 in ready:
        data = os.read(0, 1024)
        if data and unsent is None:
            typed += data
        else:
            reading.remove(0)
    if report_r in ready:
        data = os.read(report_r, 65536)
        if data:
            # The pid as soon as it comes, so a test can signal the command.
            if not report:
                sys.stderr.write(data.decode().split("\n")[0] + "\n")
                sys.stderr.flush()
            report += data
            if unsent is None and b'{"ended": true}\n' in report:
                unsent = len(typed)
                typed = b""
                os.write(ack_w, b"\0")
        else:
            reading.remove(report_r)
            ended = time.time()
            os.waitpid(shell, 0)
    if ended is not None and (master not in reading or time.time() - ended > 0.5):
        break

result = json.loads(report.decode().strip().split("\n")[-1])
if unsent:
    result["leftover"] += f"[{unsent} typed bytes never reached the terminal]"
sys.stderr.write(json.dumps(result))
