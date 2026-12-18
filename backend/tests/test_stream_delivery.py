import asyncio
import json
import unittest

from langchain_core.messages import AIMessageChunk, ToolMessage

from app.agent.retry import ModelStream, StreamingModelRetryMiddleware, is_transient_error
from app.server.api import ActiveRun, sse_event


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
            run.close(status="success", mode="investigation")
        log = captured.output[0]
        self.assertIn("mode=investigation status=success", log)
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

    async def test_idle_model_retries_before_any_public_output(self):
        run = ActiveRun(id="idle", model_stream=ModelStream(idle_seconds=0.05))
        queue = run.subscribe(catch_up=False)
        queue.get_nowait()
        middleware = StreamingModelRetryMiddleware(max_retries=1, initial_delay=0, retry_on=is_transient_error)
        calls = 0

        async def answer(request):
            nonlocal calls
            calls += 1
            if calls == 1:
                run.publish_message(AIMessageChunk(content="", additional_kwargs={"reasoning_content": "private"}), {})
                await asyncio.Event().wait()
            return "已恢复"

        with run.model_stream.bind(run.notify_model_retry):
            result = await asyncio.wait_for(middleware.awrap_model_call(None, answer), timeout=1)
        self.assertEqual(result, "已恢复")
        self.assertEqual(json.loads(queue.get_nowait()["data"]), {"type": "model_retry"})
        self.assertTrue(queue.empty())

    async def test_interrupted_visible_output_is_not_replayed(self):
        run = ActiveRun(id="visible")
        calls = 0

        async def answer(request):
            nonlocal calls
            calls += 1
            run.publish_message(AIMessageChunk(id="a", content="北向"), {})
            raise ConnectionError()

        middleware = StreamingModelRetryMiddleware(max_retries=1, initial_delay=0, retry_on=is_transient_error)
        with run.model_stream.bind(run.notify_model_retry), self.assertRaises(RuntimeError):
            await middleware.awrap_model_call(None, answer)
        self.assertEqual(calls, 1)

    async def test_stop_interrupts_wait_even_if_provider_translates_cancel_to_connection_error(self):
        run = ActiveRun(id="cancel")
        started = asyncio.Event()

        async def answer(request):
            started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                raise ConnectionError() from None

        middleware = StreamingModelRetryMiddleware(max_retries=1, initial_delay=0, retry_on=is_transient_error)
        with run.model_stream.bind(run.notify_model_retry):
            task = asyncio.create_task(middleware.awrap_model_call(None, answer))
            await asyncio.wait_for(started.wait(), timeout=1)
            run.model_stream.stop()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, timeout=1)
        self.assertEqual(run.model_stream.retries, 0)

    async def test_first_chunk_timeout_allows_slow_prefill_and_retry_is_not_replayed_after_recovery(self):
        run = ActiveRun(id="prefill", model_stream=ModelStream(idle_seconds=0.04, first_chunk_seconds=0.25))
        middleware = StreamingModelRetryMiddleware(max_retries=1, initial_delay=0, retry_on=is_transient_error)

        async def slow_prefill(request):
            await asyncio.sleep(0.08)
            run.publish_message(AIMessageChunk(id="a", content="已首字输出"), {})
            return "ok"

        with run.model_stream.bind(run.notify_model_retry):
            result = await asyncio.wait_for(middleware.awrap_model_call(None, slow_prefill), timeout=1)
        self.assertEqual(result, "ok")
        self.assertEqual(run.model_stream.retries, 0)

        run.notify_model_retry()
        retrying_catchup = run.subscribe(catch_up=True)
        events = []
        while not retrying_catchup.empty():
            events.append(retrying_catchup.get_nowait())
        self.assertEqual(events[-1]["event"], "custom")
        run.publish_message(AIMessageChunk(id="b", content="恢复"), {})
        recovered_catchup = run.subscribe(catch_up=True)
        recovered_events = []
        while not recovered_catchup.empty():
            recovered_events.append(recovered_catchup.get_nowait())
        self.assertFalse(any(item["event"] == "custom" for item in recovered_events))

    def test_publish_message_and_context_usage_handle_null_input_token_details(self):
        from app.agent.context import build_context_usage

        run = ActiveRun(id="null-details")
        chunk = AIMessageChunk.model_construct(
            id="c",
            content="ok",
            additional_kwargs={},
            response_metadata={},
            tool_calls=[],
            invalid_tool_calls=[],
            tool_call_chunks=[],
            usage_metadata={"input_tokens": 120, "output_tokens": 30, "total_tokens": 150, "input_token_details": None},
        )
        run.publish_message(chunk, {})
        self.assertEqual(run._tokens["input_tokens"], 120)
        self.assertEqual(run._tokens["output_tokens"], 30)
        self.assertNotIn("cache_read_tokens", run._tokens)

        usage = build_context_usage(
            {"input_tokens": 120, "output_tokens": 30, "total_tokens": 150, "input_token_details": None},
            max_input_tokens=1000,
            model="deepseek-flash",
        )
        self.assertIsNotNone(usage)
        self.assertIsNone(usage["cache_read_tokens"])

    async def test_publish_ui_merges_incremental_props_for_catch_up_subscribers(self):
        run = ActiveRun(id="run-coalesce")
        live = run.subscribe(catch_up=False)
        run.publish_ui({
            "type": "ui", "id": "row-1", "name": "station_row",
            "props": {"station_uuid": "s1", "station_name": "K1-01", "status": "pending"},
            "metadata": {"merge": True},
        })
        run.publish_ui({
            "type": "ui", "id": "row-1", "name": "station_row",
            "props": {"status": "screened", "screening": "建议调查"},
            "metadata": {"merge": True},
        })
        run.publish_ui({
            "type": "ui", "id": "row-1", "name": "station_row",
            "props": {"vision": {"status": "done", "shape": "缓慢同向"}},
            "metadata": {"merge": True},
        })
        self.assertEqual(len(run.events_since_values), 1)
        merged_payload = json.loads(run.events_since_values[0]["data"])
        self.assertEqual(merged_payload["props"], {
            "station_uuid": "s1",
            "station_name": "K1-01",
            "status": "screened",
            "screening": "建议调查",
            "vision": {"status": "done", "shape": "缓慢同向"},
        })
        # 实时订阅者仍依次收到三条增量事件（metadata + 3 条 custom）。
        self.assertEqual(live.qsize(), 4)
        rejoined = run.subscribe(catch_up=True)
        # 重连订阅者只收到 metadata + 合并后的完整快照，不丢失早期字段。
        self.assertEqual(rejoined.qsize(), 2)
        await rejoined.get()
        caught_up = json.loads((await rejoined.get())["data"])
        self.assertEqual(caught_up["props"]["station_name"], "K1-01")
        self.assertEqual(caught_up["props"]["vision"]["shape"], "缓慢同向")

        # 非 merge 事件整体替换 props，不残留旧字段。
        run.publish_ui({
            "type": "ui", "id": "row-1", "name": "station_row",
            "props": {"status": "reset"},
        })
        replaced = json.loads(run.events_since_values[0]["data"])
        self.assertEqual(replaced["props"], {"status": "reset"})
