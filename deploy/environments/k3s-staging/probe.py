# probe.ts for SearXNG's pod, which has Python and no Bun (network-test.sh). The words mean the same.
#   probe.py <tcp|proxy> <host> <port>
# `proxy` asks Smokescreen for a way to that address: open when it gives one, refused when it turns the address away.
import socket
import sys

kind, host, port = sys.argv[-3:]
WAIT_S = 1.3


def tcp():
    with socket.create_connection((host, int(port)), WAIT_S):
        return "open"


def proxy():
    with socket.create_connection(("smokescreen", 4750), 5) as way:
        way.sendall(f"CONNECT {host}:{port} HTTP/1.1\r\nHost: {host}:{port}\r\n\r\n".encode())
        status = way.recv(64).split(b" ")[1].decode()
    return {"200": "open", "407": "refused"}.get(status, status)


word = "silent"
for _ in range(5):
    try:
        word = proxy() if kind == "proxy" else tcp()
    except ConnectionRefusedError:
        word = "refused"
    except TimeoutError:
        continue
    except OSError as error:
        word = type(error).__name__
    break
print(word)
