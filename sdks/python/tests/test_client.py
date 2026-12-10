"""Run with: python -m unittest discover -s tests   (from sdks/python)"""
import json
import os
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from realtimefetch import RealtimeFetch, RealtimeFetchError  # noqa: E402

PAGE = {
    "url": "https://example.com",
    "finalUrl": "https://example.com/",
    "statusCode": 200,
    "contentType": "text/html",
    "renderedWith": "http",
    "fetchedAt": "2026-01-01T00:00:00.000Z",
    "cached": False,
    "elapsedMs": 120,
    "metadata": {"title": "Example"},
    "markdown": "# Example",
    "links": ["https://example.com/a"],
}


class Handler(BaseHTTPRequestHandler):
    seen = []
    reply = (200, {"success": True, "data": PAGE})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Handler.seen.append((self.path, dict(self.headers), body))
        status, payload = Handler.reply
        text = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(text)))
        self.end_headers()
        self.wfile.write(text)

    def log_message(self, *args):
        pass


class ClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        Handler.seen = []
        Handler.reply = (200, {"success": True, "data": PAGE})
        self.client = RealtimeFetch(api_key="rt_test_key", api_url=self.url + "/")

    def test_scrape_sends_key_and_only_the_options_given(self):
        result = self.client.scrape("https://example.com", formats=["markdown", "links"], max_age=0, only_main_content=False)
        path, headers, body = Handler.seen[0]
        self.assertEqual(path, "/v1/scrape")
        self.assertEqual(headers["Authorization"], "Bearer rt_test_key")
        self.assertEqual(body, {"url": "https://example.com", "formats": ["markdown", "links"], "maxAge": 0, "onlyMainContent": False})
        self.assertEqual(result.markdown, "# Example")
        self.assertEqual(result.final_url, "https://example.com/")
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.links, ["https://example.com/a"])
        self.assertEqual(result.metadata["title"], "Example")
        self.assertIsNone(result.html)
        self.assertEqual(result.raw, PAGE)

    def test_markdown_returns_the_text(self):
        self.assertEqual(self.client.markdown("https://example.com", render="never"), "# Example")
        self.assertEqual(Handler.seen[0][2], {"url": "https://example.com", "formats": ["markdown"], "render": "never"})

    def test_no_key_sends_no_authorization_header(self):
        RealtimeFetch(api_key="", api_url=self.url).scrape("https://example.com")
        self.assertNotIn("Authorization", Handler.seen[0][1])

    def test_api_error_carries_code_and_status(self):
        Handler.reply = (401, {"success": False, "error": {"code": "UNAUTHORIZED", "message": "Bad key"}})
        with self.assertRaises(RealtimeFetchError) as caught:
            self.client.scrape("https://example.com")
        self.assertEqual((caught.exception.code, caught.exception.status, caught.exception.message), ("UNAUTHORIZED", 401, "Bad key"))

    def test_non_json_answer(self):
        Handler.reply = (502, b"<html>Bad gateway</html>")
        with self.assertRaises(RealtimeFetchError) as caught:
            self.client.scrape("https://example.com")
        self.assertEqual((caught.exception.code, caught.exception.status), ("HTTP_502", 502))

    def test_unreachable_api(self):
        with self.assertRaises(RealtimeFetchError) as caught:
            RealtimeFetch(api_key="k", api_url="http://127.0.0.1:1", timeout=2).scrape("https://example.com")
        self.assertEqual(caught.exception.code, "CONNECTION_FAILED")
        self.assertIsNone(caught.exception.status)


if __name__ == "__main__":
    unittest.main()
