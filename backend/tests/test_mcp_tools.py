import unittest
from unittest.mock import patch

from langchain_core.messages import AIMessage, HumanMessage
from mcp.server.fastmcp import FastMCP
from mcp.shared.memory import create_connected_server_and_client_session
from mcp.types import ToolAnnotations

from app.agent.artifacts import SensorReading
from app.agent.graph import create_lma_agent
from app.agent.mcp_tools import discover_sensors
from app.config import SensorServer
from app.server.messages import project_message
from runtime_fixtures import ScriptedModel


class SensorTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_approved_readers_reach_model_and_produce_evidence(self):
        server = FastMCP("test")

        @server.tool(annotations=ToolAnnotations(readOnlyHint=True))
        def rain(station: str) -> SensorReading:
            return SensorReading(station_name=station, metric="小时雨量", unit="mm", value=12.5,
                                 observed_at="2026-11-12T13:00:00+08:00")

        @server.tool()
        def reset() -> str:
            return "禁止"

        endpoint = SensorServer(url="http://localhost/mcp", tools={"rain": "查询小时雨量", "reset": "重置"})
        with patch("app.agent.mcp_tools.session", lambda _: create_connected_server_and_client_session(server)):
            sensors = await discover_sensors([endpoint])
            self.assertEqual([tool.name for tool in sensors], ["sensor_rain"])
            model = ScriptedModel(script=[
                AIMessage(content="", tool_calls=[{"name": "sensor_rain", "args": {"station": "甲"}, "id": "r1"}]),
                AIMessage(content="完成"),
            ])
            agent = create_lma_agent(model, agent_tools=[], extra_tools=sensors, summary_model=model)
            result = await agent.ainvoke({"messages": [HumanMessage(content="雨量")]})
            envelope = project_message(result["messages"][-2])["artifact"]
            self.assertEqual(envelope["data"]["value"], 12.5)
            self.assertRegex(envelope["evidence_id"], "^E[0-9a-f]{6}$")
            self.assertIn(envelope["evidence_id"], model.inputs[-1][-1].text)
