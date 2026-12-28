"""A stand-in for Vercel AI Gateway, to try the AI features without a key, a network or a bill.

    python -m tests.fake_gateway 8090
    AI_GATEWAY_URL=http://127.0.0.1:8090 AI_GATEWAY_API_KEY=fake uvicorn src.api.main:app --port 8001

Blitz then looks something up and streams a table. A few words in the message change what happens:
"scores" uses a lookup at ESPN, "two" runs two lookups at once, "slow" streams slowly, "break" cuts the answer off, and "down" refuses.
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ANSWER = """Here's how the top of the league looks, from Apex's numbers:

| Receiver | Team | Separation | Targets |
|---|---|---|---|
| Example One | CIN | 3.4 yards | 112 |
| Example Two | DET | 3.1 yards | 98 |

- **Separation** is how far the nearest defender is when the ball arrives.
- The Lions won 20\u201317.

Want to see one of them week by week?"""


def reply_to(body: dict) -> tuple:
    """The text and the tool calls for a chat request."""
    messages = body["messages"]
    asked = str(next(m["content"] for m in reversed(messages) if m["role"] == "user")).lower()
    if messages[-1]["role"] == "tool" or body.get("tool_choice") == "none" or not body.get("tools"):
        return asked, ANSWER, []
    calls = [("query_ngs_metrics", {"position": "WR", "metric": "separation"})]
    if "scores" in asked:
        calls = [("get_live_scores", {"league": "nfl"})]
    if "two" in asked:
        calls.append(("query_ngs_metrics", {"position": "QB"}))
    return asked, "", [
        {"index": n, "id": f"call_{len(messages)}_{n}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
        for n, (name, args) in enumerate(calls)
    ]


class Gateway(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _json(self, status: int, content: dict) -> None:
        content = json.dumps(content).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path.endswith("/embeddings"):
            texts = body["input"] if isinstance(body["input"], list) else [body["input"]]
            vectors = [[1.0 + len(text) % 7] + [1.0] * (body["dimensions"] - 1) for text in texts]
            return self._json(200, {"data": [{"index": n, "embedding": v} for n, v in enumerate(vectors)]})
        asked, text, calls = reply_to(body)
        if "down" in asked:
            return self._json(503, {"error": {"message": "down", "type": "overloaded"}})
        if not body.get("stream"):
            message = {"role": "assistant", "content": text or None, "tool_calls": calls}
            return self._json(200, {"choices": [{"message": message, "finish_reason": "tool_calls" if calls else "stop"}]})

        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        pieces = [{"tool_calls": [call]} for call in calls] or [{"content": word} for word in text.replace(" ", " \0").split("\0")]
        for number, delta in enumerate(pieces):
            if "break" in asked and not calls and number == 20:
                return
            self._part({"delta": delta, "finish_reason": None})
            time.sleep(0.4 if "slow" in asked else 0.02)
        self._part({"delta": {}, "finish_reason": "tool_calls" if calls else "stop"})
        self.wfile.write(b"data: [DONE]\n\n")

    def _part(self, choice: dict) -> None:
        self.wfile.write(f"data: {json.dumps({'choices': [{'index': 0, **choice}]})}\n\n".encode())
        self.wfile.flush()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
    print(f"Fake gateway on http://127.0.0.1:{port}")
    ThreadingHTTPServer(("127.0.0.1", port), Gateway).serve_forever()
