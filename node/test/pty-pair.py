"""Runs `brief pair --token` in a pseudo-terminal for test/cli.test.ts and prints, as JSON, the
terminal's echo and canonical flags when the prompt shows and after the process ends, how it
ended, and what it wrote. Usage: pty-pair.py <node> <brief.mjs> type|long|SIG...; for `type`, what
to type comes on standard input (never as an argument). Once pairing waits for the welcome brief's
answer, it is stopped with SIGINT, as Ctrl-C stops it."""
import json, os, pty, resource, select, signal, sys, termios, time

node, cli, how = sys.argv[1:4]
typed = sys.stdin.read()


def flags(fd):
    lflag = termios.tcgetattr(fd)[3]
    return {"echo": bool(lflag & termios.ECHO), "icanon": bool(lflag & termios.ICANON)}


master, slave = pty.openpty()
pid = os.fork()
if pid == 0:
    os.setsid()
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    for fd in (0, 1, 2):
        os.dup2(slave, fd)
    os.close(master)
    os.close(slave)
    os.execv(node, [node, cli, "pair", "--token"])

output = b""


def drain(seconds):
    global output
    end = time.time() + seconds
    while True:
        ready, _, _ = select.select([master], [], [], max(0, min(0.05, end - time.time())))
        if ready:
            output += os.read(master, 65536)
        elif time.time() >= end:
            return


deadline = time.time() + 15
while b"Paste the credential" not in output and time.time() < deadline:
    drain(0.05)
at_prompt = flags(slave)

if how == "type":
    os.write(master, (typed + "\r").encode())
elif how == "long":
    for _ in range(20):
        os.write(master, b"a" * 500)
        drain(0.01)
    os.write(master, b"\r")
else:
    os.kill(pid, getattr(signal, how))

status = None
interrupted = False
end = time.time() + 15
while time.time() < end:
    drain(0.05)
    if not interrupted and b"Waiting for your answer" in output:
        interrupted = True
        os.kill(pid, signal.SIGINT)
    done, status = os.waitpid(pid, os.WNOHANG)
    if done:
        break
else:
    os.kill(pid, signal.SIGKILL)
    _, status = os.waitpid(pid, 0)
drain(0.1)

print(json.dumps({
    "atPrompt": at_prompt,
    "after": flags(slave),
    "exit": os.WEXITSTATUS(status) if os.WIFEXITED(status) else None,
    "signal": os.WTERMSIG(status) if os.WIFSIGNALED(status) else None,
    "output": output.decode("utf8", "replace"),
}))
