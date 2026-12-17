import asyncio
import json
import unittest

from langchain_core.messages import AIMessageChunk, ToolMessage

from app.server.api import ActiveRun


class StreamDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_first_text_is_immediate_and_private_chunks_are_never_replayed(self):
        run = ActiveRun(id="test")
        queue = run.subscribe(catch_up=False)
        self.assertEqual(queue.get_nowait()["event"], "metadata")
        for _ in range(200):
            run.publish_message(AIMessageChunk(id="answer", content="", additional_kwargs={"reasoning_content": "private"}), {})
        self.assertTrue(queue.empty())
        run.publish_message(AIMessageChunk(id="answer", content="北"), {})
        self.assertEqual(json.loads(queue.get_nowait()["data"])[0]["content"][0]["text"], "北")
        for token in ["向", " ", "0", ".", "5", " mm"]:
            run.publish_message(AIMessageChunk(id="answer", content=token), {})
        tail = await asyncio.wait_for(queue.get(), timeout=1)
        self.assertEqual(json.loads(tail["data"])[0]["content"][0]["text"], "向 0.5 mm")
        replay = run.subscribe(catch_up=True)
        replay.get_nowait()
        self.assertEqual(replay.qsize(), 2)
        self.assertNotIn("private", replay.get_nowait()["data"])
        self.assertEqual(replay.get_nowait(), tail)

    async def test_tool_arguments_and_final_usage_arrive_in_order_before_result(self):
        run = ActiveRun(id="test")
        queue = run.subscribe(catch_up=False)
        queue.get_nowait()
        for token in ['{"n":', '1', '2', '}']:
            first = token.startswith('{')
            chunk = AIMessageChunk(id="call", content="", tool_call_chunks=[{
                "id": "n" if first else None, "name": "compute" if first else None,
                "index": 0, "args": token,
            }])
            run.publish_message(chunk, {"langgraph_node": "model"})
        usage = {"input_tokens": 1, "output_tokens": 2, "total_tokens": 3}
        run.publish_message(AIMessageChunk(id="call", content="", usage_metadata=usage), {})
        run.publish_message(ToolMessage(content="ok", tool_call_id="n"), {})
        with self.assertLogs("uvicorn.lma.stream", level="INFO") as captured:
            run.close(status="success", mode="quick")
        log = captured.output[0]
        self.assertIn("mode=quick status=success", log)
        self.assertIn("first_text_ms=None", log)
        self.assertRegex(log, r"first_tool_result_ms=\d+")
        self.assertNotIn("compute", log)
        messages = []
        while (event := queue.get_nowait()) is not None:
            messages.append(json.loads(event["data"])[0])
        args = "".join(c["args"] for msg in messages for c in msg.get("tool_call_chunks", []))
        self.assertEqual(json.loads(args), {"n": 12})
        self.assertEqual(messages[-2]["usage_metadata"], usage)
        self.assertEqual(messages[-1]["tool_call_id"], "n")

    async def test_new_message_error_and_close_drain_all_pending_text_in_order(self):
        run = ActiveRun(id="test")
        queue = run.subscribe(catch_up=False)
        queue.get_nowait()
        for identity, text in [("first", "北向"), ("second", "东向")]:
            for token in text:
                run.publish_message(AIMessageChunk(id=identity, content=token), {})
        run.publish({"event": "error", "data": "{}"})
        run.close(status="error", mode="default")
        events = [queue.get_nowait() for _ in range(queue.qsize())]
        self.assertEqual(events[-2]["event"], "error")
        self.assertIsNone(events[-1])
        self.assertEqual(
            [json.loads(event["data"])[0]["content"][0]["text"] for event in events[:-2]],
            list("北向东向"),
        )
