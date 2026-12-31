# PROTOTYPE (ENG-8699), throwaway. A client that sends the whole body before it reads anything, as
# browsers do (the client of honojs/node-server#435). Plain blocking sockets: unlike a Node socket,
# a failed send does not throw away a response that is already waiting.
#   python3 send_then_read.py <host> <port> <path> <size> <chunked 0|1> <bytes-per-second, 0 = full speed>
import json, socket, sys, time

host, port, path, size, chunked, rate = sys.argv[1], int(sys.argv[2]), sys.argv[3], int(sys.argv[4]), sys.argv[5] == "1", int(sys.argv[6])
chunk = b"a" * 65536
started = time.monotonic()
sock = socket.create_connection((host, port))
sock.settimeout(20)
sent, send_error = 0, None
try:
    head = f"POST {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/octet-stream\r\n"
    head += "Transfer-Encoding: chunked\r\n\r\n" if chunked else f"Content-Length: {size}\r\n\r\n"
    sock.sendall(head.encode())
    while sent < size:
        part = chunk[: size - sent]
        sock.sendall((b"%x\r\n" % len(part)) + part + b"\r\n" if chunked else part)
        sent += len(part)
        if rate:
            ahead = sent / rate - (time.monotonic() - started)
            if ahead > 0.005:
                time.sleep(ahead)
    if chunked:
        sock.sendall(b"0\r\n\r\n")
except socket.timeout:
    send_error = "HANG 20s (server neither reads nor closes)"
except OSError as error:
    send_error = type(error).__name__
send_ms = round((time.monotonic() - started) * 1000)

status, read_error, data = None, None, b""
sock.settimeout(5)
try:
    while b"\r\n\r\n" not in data:
        part = sock.recv(65536)
        if not part:
            break
        data += part
except socket.timeout:
    read_error = "no response in 5s"
except OSError as error:
    read_error = type(error).__name__
if data.startswith(b"HTTP/1.1 "):
    status = int(data[9:12])
print(json.dumps({"status": status, "sendError": send_error, "readError": read_error, "sentMB": round(sent / 1048576), "sendMs": send_ms}))
