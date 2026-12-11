"""Deterministic synthetic provider boundary; Hub and Taxonomy run their real applications."""
import json
from http.server import BaseHTTPRequestHandler


def complete(data):
    if "candidate_ids" in data:
        candidates = []
        if not data["topics"] and len(data["records"]) >= 3:
            support = [row["id"] for row in data["records"][:3]]
            for index, label in enumerate(("Delivery", "Delivery delays", "Billing", "Billing confusion")):
                candidates.append({"id": data["candidate_ids"][index], "label": label,
                    "parent_id": data["candidate_ids"][index - 1] if index % 2 else None,
                    "support": support})
        return {"candidates": candidates}
    if "candidates" in data:
        return {"decisions": [{"id": row["id"], "novelty": "distinct", "placement": "valid"}
                              for row in data["candidates"]]}
    parents = {topic["parent_id"] for topic in data["topics"]}
    return {"assignments": [{"topic_id": topic["id"],
        "evidence": [{"source": data["evidence_spans"][0]["id"]}]}
        for topic in data["topics"] if topic["id"] not in parents]}


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        size = int(self.headers.get("Content-Length", "0"))
        if self.headers.get("Authorization") != "Bearer synthetic-topics-provider" or not 0 < size <= 8 * 1024 * 1024:
            self.send_error(400)
            return
        body = json.loads(self.rfile.read(size))
        if self.path == "/v1/embeddings":
            inputs = body["input"] if isinstance(body["input"], list) else [body["input"]]
            result = {"object": "list", "model": body["model"], "usage": {"prompt_tokens": len(inputs), "total_tokens": len(inputs)},
                "data": [{"object": "embedding", "index": index, "embedding": [1.0] + [0.0] * 767}
                         for index, _ in enumerate(inputs)]}
        elif self.path == "/v1/chat/completions":
            prompt = body["messages"][-1]["content"]
            data = json.loads(prompt.rsplit("Data:\n", 1)[1]) if "Data:\n" in prompt else None
            result = {"id": "synthetic-topics", "object": "chat.completion", "created": 0, "model": body["model"],
                "choices": [{"index": 0, "message": {"role": "assistant", "content": json.dumps(complete(data) if data is not None else {"ok": True})}, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2}}
        else:
            self.send_error(404)
            return
        raw = json.dumps(result).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)
