"""生产 create_agent 工厂回归；使用可控模型，不访问真实平台。"""

import asyncio
import unittest
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch


from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver

from app.agent import graph, summarization, message_context
from app.beidou.client import BeidouApiError
from runtime_fixtures import ScriptedModel, call


class AgentRuntimeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.settings = SimpleNamespace(
            agent_max_retries=2, agent_retry_initial_delay=0.5, agent_retry_max_delay=4.0,
            agent_model_run_limit=20, agent_tool_run_limit=40, context_token_threshold=800_000,
            context_model_context=1_048_576,
            context_keep_tokens=400000, context_summary_max_tokens=2000, llm_model="test",
        )
        for module in (graph, summarization):
            patcher = patch.object(module, "get_settings", return_value=self.settings)
            patcher.start()
            self.addCleanup(patcher.stop)

        patcher = patch.object(graph, "_get_summary_model", return_value=ScriptedModel(script=[]))
        patcher.start()
        self.addCleanup(patcher.stop)

    async def test_quick_turn_keeps_tools_and_history_without_changing_next_model(self):
        @tool
        def station() -> str:
            """读取测点事实。"""
            return "测点有 3 条有效观测"

        normal = ScriptedModel(script=[AIMessage(content="开始调查"), AIMessage(content="有效观测有 3 条")])
        quick = ScriptedModel(script=[call(), AIMessage(content="已取得 3 条观测")])
        agent = graph.create_lma_agent(
            normal, quick_model=quick, agent_tools=[station], checkpointer=InMemorySaver(),
        )
        config = {"configurable": {"thread_id": "switch"}}
        for question, enabled in [("开始", False), ("查数", True), ("再解释一下", False)]:
            result = await agent.ainvoke(
                {"messages": [HumanMessage(content=question)], "quick_mode": enabled}, config,
            )
        self.assertEqual(result["messages"][-1].text, "有效观测有 3 条")
        self.assertIn("开始调查", [message.text for message in quick.inputs[0]])
        self.assertIn("测点有 3 条有效观测", quick.inputs[-1][-1].text)
        self.assertIn("已取得 3 条观测", [message.text for message in normal.inputs[-1]])

    async def test_long_quick_turn_keeps_tool_pairs_when_default_model_continues(self):
        @tool
        def station() -> str:
            """读取测点事实。"""
            return "有效观测"

        quick = ScriptedModel(script=[call("a"), call("b"), call("c")])
        normal = ScriptedModel(script=[call("d"), AIMessage(content="四次查询均有观测")])
        agent = graph.create_lma_agent(normal, quick_model=quick, agent_tools=[station])
        result = await agent.ainvoke({"messages": [HumanMessage(content="调查多站")], "quick_mode": True})
        self.assertEqual(result["messages"][-1].text, "四次查询均有观测")
        self.assertEqual(sum(isinstance(item, HumanMessage) for item in result["messages"]), 1)
        for index, messages in enumerate(normal.inputs):
            users = [i for i, item in enumerate(messages) if isinstance(item, HumanMessage)]
            self.assertEqual(len(users), 2)
            self.assertEqual(messages[users[-1] - 1].tool_call_id, "c")
            expected = ["a", "b", "c", "d"][:3 + index]
            self.assertEqual([item.tool_call_id for item in messages if isinstance(item, ToolMessage)], expected)

    async def test_malformed_tool_arguments_are_corrected_without_executing_or_losing_evidence(self):
        invocations = []

        @tool
        def station() -> str:
            """读取测点事实。"""
            invocations.append('station')
            return '已取得事实'

        malformed = AIMessage(content='', invalid_tool_calls=[{
            'type': 'invalid_tool_call', 'id': 'malformed', 'name': 'station',
            'args': '{broken', 'error': 'Invalid JSON',
        }])
        malformed.additional_kwargs['tool_calls'] = [{'id': 'malformed', 'type': 'function',
            'function': {'name': 'station', 'arguments': '{broken'}}]
        model = ScriptedModel(script=[call(), malformed, AIMessage(content='根据已取得事实作答')])
        agent = graph.create_lma_agent(model, agent_tools=[station], retry_delay=0)
        result = await agent.ainvoke({'messages': [HumanMessage(content='读取并解释')]})
        self.assertEqual(invocations, ['station'])
        self.assertEqual(result['messages'][-1].text, '根据已取得事实作答')
        self.assertEqual(len(model.inputs), 3)
        self.assertTrue(result['messages'][-2].invalid_tool_calls)
        self.assertFalse(model.inputs[-1][-1].invalid_tool_calls)
        self.assertNotIn('tool_calls', model.inputs[-1][-1].additional_kwargs)
        self.assertIn('该部分调用未执行', model.inputs[-1][-1].text)

    async def test_internal_call_markup_is_not_an_answer_or_an_executable_call(self):
        model = ScriptedModel(script=[
            AIMessage(content="\n<｜｜DSML｜｜ calls>\n<｜｜DSML｜｜ invoke name=\"compute\">"),
            AIMessage(content="缺少数据，暂时无法计算"),
        ])
        agent = graph.create_lma_agent(model, agent_tools=[])
        result = await agent.ainvoke({"messages": [HumanMessage(content="按周比较")]})
        answers = [item.text for item in result["messages"] if isinstance(item, AIMessage)]
        self.assertEqual(answers, ["缺少数据，暂时无法计算"])

    async def test_empty_model_output_is_retried_then_fails_explicitly_at_budget(self):
        model = ScriptedModel(script=[AIMessage(id='empty', content=''), AIMessage(content='数据缺测，不能判断')])
        agent = graph.create_lma_agent(model, agent_tools=[], retry_delay=0)
        result = await agent.ainvoke({'messages': [HumanMessage(content='解释当前情况')]})
        self.assertEqual(result['messages'][-1].text, '数据缺测，不能判断')
        self.assertNotIn('empty', [message.id for message in result['messages']])

        self.settings.agent_model_run_limit = 2
        model = ScriptedModel(script=[AIMessage(content=''), AIMessage(content='')])
        agent = graph.create_lma_agent(model, agent_tools=[], retry_delay=0)
        with self.assertRaisesRegex(ValueError, '未返回可用回答'):
            await agent.ainvoke({'messages': [HumanMessage(content='解释当前情况')]})
        self.assertEqual(len(model.inputs), 2)

    def test_summary_threshold_must_fit_inside_the_model_window(self):
        with self.assertRaisesRegex(ValueError, "CONTEXT_TOKEN_THRESHOLD"):
            graph.create_lma_agent(ScriptedModel(script=[], profile={"max_input_tokens": 128_000}), agent_tools=[])

    async def test_malformed_calls_cannot_bypass_model_budget(self):
        self.settings.agent_model_run_limit = 2
        malformed = AIMessage(content='', invalid_tool_calls=[{
            'type': 'invalid_tool_call', 'id': 'malformed', 'name': 'station',
            'args': '{broken', 'error': 'Invalid JSON',
        }])
        model = ScriptedModel(script=[malformed, malformed.model_copy()])
        agent = graph.create_lma_agent(model, agent_tools=[], retry_delay=0)
        with self.assertRaisesRegex(ValueError, '预算'):
            await agent.ainvoke({'messages': [HumanMessage(content='读取并解释')]})
        self.assertEqual(len(model.inputs), 2)

    async def test_production_loop_checkpoint_metadata_usage_and_time(self):
        @tool
        def station() -> str:
            """读取站点。"""
            return "站点甲，缺测"

        model = ScriptedModel(profile={"max_input_tokens": 1_048_576}, script=[call(), AIMessage(
            content="数据缺测，不能判断",
            additional_kwargs={"reasoning_content": "核对证据"},
            usage_metadata={"input_tokens": 321, "output_tokens": 20, "total_tokens": 341},
        ), AIMessage(content="仍需补充")])
        agent = graph.create_lma_agent(model, agent_tools=[station], checkpointer=InMemorySaver(), retry_delay=0)
        config = {"configurable": {"thread_id": "production-test"}}
        first = datetime.fromisoformat("2026-09-15T10:00:00+08:00")
        second = datetime.fromisoformat("2026-09-16T11:00:00+08:00")
        with patch.object(message_context, "business_now", return_value=first):
            result = await agent.ainvoke({"messages": [HumanMessage(content="今天如何？")]}, config)
        self.assertEqual([m.type for m in result["messages"]], ["human", "ai", "tool", "ai"])
        self.assertEqual(result["messages"][0].additional_kwargs["lma_context"]["sent_at"], first.isoformat())
        self.assertEqual(result["messages"][-1].additional_kwargs["reasoning_content"], "核对证据")
        self.assertEqual(result["context_usage"]["input_tokens"], 321)
        self.assertEqual(result["context_usage"]["max_input_tokens"], 1_048_576)
        self.assertAlmostEqual(result["context_usage"]["usage_ratio"], 321 / 1_048_576)
        self.assertEqual(model.inputs[0][0].content, model.inputs[1][0].content)
        with patch.object(message_context, "business_now", return_value=second):
            result = await agent.ainvoke({"messages": [HumanMessage(content="昨天呢？")]}, config)
        self.assertEqual(len(result["messages"]), 6)
        self.assertEqual(result["messages"][4].additional_kwargs["lma_context"]["sent_at"], second.isoformat())
        self.assertEqual(result["messages"][0].content, "今天如何？")
        self.assertIn(first.isoformat(), model.inputs[0][1].content)
        self.assertIn("timezone: Asia/Shanghai", model.inputs[0][1].content)
        self.assertEqual(model.inputs[0][1].model_dump(), model.inputs[1][1].model_dump())
        self.assertEqual(model.inputs[1][1].model_dump(), model.inputs[2][1].model_dump())
        self.assertEqual(
            [message.model_dump() for message in model.inputs[1]],
            [message.model_dump() for message in model.inputs[2][:len(model.inputs[1])]],
        )
        self.assertIn(second.isoformat(), model.inputs[2][-1].content)
        self.assertNotIn("recommendations", result)
        self.assertEqual(len(model.inputs), 3)
        self.assertNotIn("get_current_time", [tool.name for tool in graph.tools])
        self.assertEqual(result["context_usage"]["input_tokens"], 321)


        attempts = {"station": 0, "weather": 0}

        @tool
        def station() -> str:
            """读取失败站点。"""
            attempts["station"] += 1
            raise TimeoutError("https://internal.invalid/?password=secret")

        @tool
        def weather() -> str:
            """读取气象。"""
            attempts["weather"] += 1
            return "成功"

        request = AIMessage(content="", tool_calls=[*call().tool_calls,
            {"id": "call-2", "name": "weather", "args": {}}])
        agent = graph.create_lma_agent(ScriptedModel(script=[request, AIMessage(content="说明数据限制")]),
                                       agent_tools=[station, weather], retry_delay=0)
        result = await agent.ainvoke({"messages": [HumanMessage(content="查询")]})
        results = {m.name: m for m in result["messages"] if m.type == "tool"}
        self.assertEqual(attempts, {"station": 3, "weather": 1})
        self.assertEqual(results["station"].status, "error")
        self.assertEqual(results["weather"].status, "success")
        self.assertNotIn("secret", results["station"].content)
        self.assertNotIn("internal.invalid", results["station"].content)


    async def test_nontransient_tool_error_not_retried_and_interrupt_propagates(self):
        from langgraph.errors import GraphInterrupt

        for error in (ValueError("private error"), GraphInterrupt(())):
            attempts = []

            @tool
            def station() -> str:
                """读取站点。"""
                attempts.append(1)
                raise error

            agent = graph.create_lma_agent(ScriptedModel(script=[call(), AIMessage(content="完成")]),
                                           agent_tools=[station], retry_delay=0)
            result = await agent.ainvoke({"messages": [HumanMessage(content="查询")]})
            self.assertEqual(len(attempts), 1)
            if isinstance(error, ValueError):
                self.assertEqual(result["messages"][2].status, "error")
                self.assertNotIn("private", result["messages"][2].content)
            else:
                self.assertFalse(any(m.type == "tool" for m in result["messages"]))

    async def test_model_retry_and_failure_preserve_user_checkpoint(self):
        model = ScriptedModel(script=[TimeoutError(), AIMessage(content="完成")])
        agent = graph.create_lma_agent(model, agent_tools=[], retry_delay=0)
        result = await agent.ainvoke({"messages": [HumanMessage(content="查询")]})
        self.assertEqual(result["messages"][-1].content, "完成")
        self.assertEqual(len(model.inputs), 2)
        model = ScriptedModel(script=[TimeoutError() for _ in range(3)])
        agent = graph.create_lma_agent(model, agent_tools=[], checkpointer=InMemorySaver(), retry_delay=0)
        config = {"configurable": {"thread_id": "model-failure"}}
        with self.assertRaises(TimeoutError):
            await agent.ainvoke({"messages": [HumanMessage(content="查询")]}, config)
        self.assertEqual((await agent.aget_state(config)).values["messages"][-1].content, "查询")

    async def test_nonstandard_reasoning_fields_are_not_promoted(self):
        model = ScriptedModel(script=[AIMessage(
            content="完成",
            additional_kwargs={"reasoning": "不得提升", "thinking": "不得提升"},
            response_metadata={"reasoning_content": "不得提升"},
        )])
        agent = graph.create_lma_agent(model, agent_tools=[])
        result = await agent.ainvoke({"messages": [HumanMessage(content="查询")]})
        response = result["messages"][-1]
        self.assertNotIn("reasoning_content", response.additional_kwargs)

    async def test_model_budget_stops_loop_and_resets_next_run(self):
        from langchain.agents.middleware.model_call_limit import ModelCallLimitExceededError
        self.settings.agent_model_run_limit = 2
        calls = []
        @tool
        def station():
            """读取站点证据。"""
            calls.append(1)
            return "已取得证据"
        model = ScriptedModel(script=[call("c1"), call("c2"), AIMessage(content="下一轮可以继续")])
        agent = graph.create_lma_agent(model, agent_tools=[station], checkpointer=InMemorySaver())
        config = {"configurable": {"thread_id": "limited"}}
        with self.assertRaises(ModelCallLimitExceededError):
            await agent.ainvoke({"messages": [HumanMessage(content="循环查询")]}, config)
        self.assertEqual(len(model.inputs), 2)
        self.assertEqual(len(calls), 2)
        state = (await agent.aget_state(config)).values
        self.assertEqual(len([m for m in state["messages"] if m.type == "tool"]), 2)
        result = await agent.ainvoke({"messages": [HumanMessage(content="下一轮")]}, config)
        self.assertEqual(result["messages"][-1].content, "下一轮可以继续")

    async def test_final_model_call_answers_from_evidence_instead_of_failing(self):
        self.settings.agent_model_run_limit = 2
        @tool
        def station():
            """读取站点证据。"""
            return "已取得证据"
        model = ScriptedModel(script=[call("c1"), AIMessage(content="基于已有证据作答")])
        agent = graph.create_lma_agent(model, agent_tools=[station])
        result = await agent.ainvoke({"messages": [HumanMessage(content="循环查询")]})
        self.assertEqual(result["messages"][-1].content, "基于已有证据作答")
        first_system, final_system = model.inputs[0][0].content, model.inputs[1][0].content
        self.assertNotIn("最后一次作答", first_system)
        self.assertIn("最后一次作答", final_system)

    async def test_local_tools_do_not_consume_query_budget(self):
        self.settings.agent_tool_run_limit = 1
        @tool
        def station():
            """读取站点。"""
            return "真实证据"
        local_tools = []
        for name in ("compute", graph.CONCLUSIONS_TOOL_NAME):
            @tool(name)
            def local():
                """不访问外部数据源的工具。"""
                return "完成"
            local_tools.append(local)
        request = AIMessage(content="", tool_calls=[
            *call("c1").tool_calls,
            *({"id": f"local-{index}", "name": item.name, "args": {}} for index, item in enumerate(local_tools)),
        ])
        model = ScriptedModel(script=[request, AIMessage(content="继续")])
        result = await graph.create_lma_agent(model, agent_tools=[station, *local_tools]).ainvoke(
            {"messages": [HumanMessage(content="查询并整理")]})
        results = [m for m in result["messages"] if m.type == "tool"]
        self.assertTrue(all(m.status == "success" for m in results))
        self.assertEqual(len(results), 1 + len(local_tools))

    async def test_conclusions_with_answer_text_end_the_turn_but_without_text_return_to_model(self):
        @tool(graph.CONCLUSIONS_TOOL_NAME)
        def conclusions():
            """登记结论。"""
            return "已登记"
        with_text = AIMessage(content="K3 近 90 天持续向东南变化。", tool_calls=[
            {"id": "c1", "name": graph.CONCLUSIONS_TOOL_NAME, "args": {}}])
        model = ScriptedModel(script=[with_text])
        result = await graph.create_lma_agent(model, agent_tools=[conclusions]).ainvoke({"messages": [HumanMessage(content="调查")]})
        self.assertEqual(result["messages"][-1].type, "tool")
        self.assertEqual(len(model.inputs), 1)

        without_text = AIMessage(content="", tool_calls=[{"id": "c2", "name": graph.CONCLUSIONS_TOOL_NAME, "args": {}}])
        model = ScriptedModel(script=[without_text, AIMessage(content="补上正文回答")])
        result = await graph.create_lma_agent(model, agent_tools=[conclusions]).ainvoke({"messages": [HumanMessage(content="调查")]})
        self.assertEqual(result["messages"][-1].content, "补上正文回答")

    async def test_tool_budget_blocks_only_exceeded_calls_and_preserves_usage(self):
        self.settings.agent_tool_run_limit = 1
        calls = []
        @tool
        def station():
            """读取站点。"""
            calls.append(1)
            return "真实证据"
        request = AIMessage(content="", tool_calls=[*call("c1").tool_calls, *call("c2").tool_calls])
        model = ScriptedModel(profile={"max_input_tokens": 1_048_576}, script=[request, AIMessage(content="说明限制",
            usage_metadata={"input_tokens": 123, "output_tokens": 2, "total_tokens": 125})])
        result = await graph.create_lma_agent(model, agent_tools=[station]).ainvoke({"messages": [HumanMessage(content="查询")]})
        self.assertEqual(len(calls), 1)
        results = [m for m in result["messages"] if m.type == "tool"]
        self.assertEqual(len(results), 2)
        self.assertEqual({m.status for m in results}, {"success", "error"})
        self.assertEqual(result["context_usage"]["input_tokens"], 123)

    async def test_official_retry_backoff_for_model_and_tool(self):
        for target in ("model", "tool"):
            with self.subTest(target=target):
                attempts = []
                @tool
                def station():
                    """测试指数退避。"""
                    attempts.append(1)
                    if len(attempts) < 3:
                        raise TimeoutError()
                    return "证据"
                script = [TimeoutError(), TimeoutError(), AIMessage(content="完成")] if target == "model" else [call(), AIMessage(content="完成")]
                agent = graph.create_lma_agent(ScriptedModel(script=script), agent_tools=[station])
                with patch("langchain.agents.middleware._retry.random.uniform", return_value=0), \
                     patch(f"langchain.agents.middleware.{target}_retry.asyncio.sleep", new_callable=AsyncMock) as sleep:
                    await agent.ainvoke({"messages": [HumanMessage(content="查询")]})
                delays = [c.args[0] for c in sleep.await_args_list if c.args[0] > 0]
                self.assertEqual(delays, [0.5, 1.0])

    async def test_tool_error_middleware_catches_generic_tool_exception(self):
        """测试通用异常只由 ToolErrorMiddleware 转换为受控错误消息。"""
        @tool
        def faulty_tool():
            """故障工具。"""
            raise RuntimeError("unexpected database disk failure")

        model = ScriptedModel(script=[
            AIMessage(content="", tool_calls=[{"id": "faulty_call", "name": "faulty_tool", "args": {}}]),
            AIMessage(content="解释限制"),
        ])
        agent = graph.create_lma_agent(model, agent_tools=[faulty_tool])
        result = await agent.ainvoke({"messages": [HumanMessage(content="触发故障")]})
        tool_messages = [m for m in result["messages"] if m.type == "tool"]
        self.assertEqual(len(tool_messages), 1)
        self.assertEqual(tool_messages[0].status, "error")
        self.assertEqual(tool_messages[0].content, "本次数据查询未能完成，暂未取得可用数据。")
        self.assertIsNone(tool_messages[0].artifact)

    async def test_platform_business_error_is_not_retried_or_exposed(self):
        attempts = []

        @tool
        def rejected_tool():
            """模拟监测平台业务拒绝。"""
            attempts.append(1)
            raise BeidouApiError("PRIVATE_CODE", "secret vendor response")

        model = ScriptedModel(script=[
            AIMessage(content="", tool_calls=[{
                "id": "rejected_call", "name": "rejected_tool", "args": {},
            }]),
            AIMessage(content="说明限制"),
        ])
        with self.assertLogs(graph.logger, level="WARNING"):
            result = await graph.create_lma_agent(
                model, agent_tools=[rejected_tool], retry_delay=0,
            ).ainvoke({"messages": [HumanMessage(content="触发业务拒绝")]})

        message = next(m for m in result["messages"] if m.type == "tool")
        self.assertEqual(attempts, [1])
        self.assertEqual(message.status, "error")
        self.assertIn("监测平台暂未返回该查询结果", message.content)
        self.assertNotIn("PRIVATE_CODE", str(message))
        self.assertNotIn("secret vendor response", str(message))
        self.assertIsNone(message.artifact)

    async def test_parallel_tools_stream_mode_finish_independently(self):
        """测试生产链路：真实 stream_mode="tools" 下同批并行工具独立完成，tool-finished 携带 artifact。"""
        import asyncio
        import time

        @tool(response_format="content_and_artifact")
        async def tool_quick() -> tuple[str, dict]:
            """Tool Quick"""
            await asyncio.sleep(0.1)
            return "已查询测点快", {
                "version": 1,
                "kind": "station_list",
                "status": "success",
                "data": {"stations": [{"station_name": "测点快"}]},
            }

        @tool(response_format="content_and_artifact")
        async def tool_medium() -> tuple[str, dict]:
            """Tool Medium"""
            await asyncio.sleep(0.3)
            return "已查询分组中", {
                "version": 1,
                "kind": "station_list",
                "status": "success",
                "data": {"groups": [{"group_name": "分组中"}]},
            }

        @tool(response_format="content_and_artifact")
        async def tool_slow() -> tuple[str, dict]:
            """Tool Slow"""
            await asyncio.sleep(0.5)
            return "已查询测点慢", {
                "version": 1,
                "kind": "gnss_series",
                "status": "success",
                "data": {"station_name": "测点慢", "points": []},
            }

        model = ScriptedModel(script=[
            AIMessage(content="", tool_calls=[
                {"id": "call-1", "name": "tool_quick", "args": {}},
                {"id": "call-2", "name": "tool_medium", "args": {}},
                {"id": "call-3", "name": "tool_slow", "args": {}},
            ]),
            AIMessage(content="所有工具均已完成"),
        ])
        agent = graph.create_lma_agent(
            model,
            agent_tools=[tool_quick, tool_medium, tool_slow],
            retry_delay=0,
            summary_model=ScriptedModel(script=[]),
        )

        t0 = time.monotonic()
        finished = []
        async for _ns, mode, payload in agent.astream(
            {"messages": [HumanMessage(content="查询数据")]},
            stream_mode=["tools"],
            subgraphs=True,
        ):
            if (
                mode == "tools"
                and isinstance(payload, dict)
                and payload.get("event") == "tool-finished"
            ):
                finished.append({
                    "time": time.monotonic() - t0,
                    "id": payload["tool_call_id"],
                    "output": payload["output"],
                })

        self.assertEqual(len(finished), 3)

        self.assertEqual(
            [item["id"] for item in finished],
            ["call-1", "call-2", "call-3"],
        )

        self.assertLess(finished[0]["time"], finished[1]["time"])
        self.assertLess(finished[1]["time"], finished[2]["time"])

        quick_output = finished[0]["output"]
        self.assertIsInstance(quick_output, ToolMessage)
        self.assertEqual(quick_output.artifact["version"], 1)
        self.assertEqual(quick_output.artifact["kind"], "station_list")
        self.assertEqual(quick_output.artifact["status"], "success")
        self.assertEqual(
            quick_output.artifact["data"]["stations"][0]["station_name"],
            "测点快",
        )

        medium_output = finished[1]["output"]
        self.assertIsInstance(medium_output, ToolMessage)
        self.assertEqual(
            medium_output.artifact["data"]["groups"][0]["group_name"],
            "分组中",
        )

        slow_output = finished[2]["output"]
        self.assertIsInstance(slow_output, ToolMessage)
        self.assertEqual(
            slow_output.artifact["data"]["station_name"],
            "测点慢",
        )
