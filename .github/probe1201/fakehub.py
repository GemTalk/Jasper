"""Stand-in for auth.docker.io: answers every token request with one fixed status."""
import http.server
import ssl
import sys

status = int(sys.argv[1])
cert, key = sys.argv[2], sys.argv[3]


class Handler(http.server.BaseHTTPRequestHandler):
    def _answer(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            self.rfile.read(length)
        body = b'{"details":"fake hub"}'
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        sys.stderr.write(f"fakehub: {self.command} {self.path} -> {status}\n")
        sys.stderr.flush()

    do_GET = _answer
    do_POST = _answer


server = http.server.HTTPServer(("127.0.0.1", 443), Handler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain(cert, key)
server.socket = ctx.wrap_socket(server.socket, server_side=True)
server.serve_forever()
