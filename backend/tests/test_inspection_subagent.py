import asyncio
import os
import sys
import unittest
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from app.agent.tool_protocol import ToolInputError
from app.inspection.report import check_inspection_request

from app.config import Settings
from app.server.api import create_app
from app.server.storage import migrate_database
from runtime_fixtures import ScriptedModel
from test_inspection_api import FakeBeidou

URI = os.environ.get("LMA_TEST_DATABASE_URI", "")


class InspectionRequestTests(unittest.TestCase):
    def test_history_reading_negation_and_scope_expansion_cannot_start_batches(self):
        for question, scope, name in [
            ("请查看上次全网巡检报告", "all", ""),
            ("只查 K3，不要巡检", "group", "K3"),
            ("巡检 K3 分组", "all", ""),
            ("巡检 K31", "group", "K3"),
            ("巡检 K3 组内所有测点", "all", ""),
            ("查看 K3 位移", "group", "K3"),
        ]:
            with self.subTest(question=question), self.assertRaises(ToolInputError):
                check_inspection_request([HumanMessage(content=question)], scope, name)

    def test_only_one_batch_per_turn(self):
        question = HumanMessage(content="巡检全网")
        messages = [question, ToolMessage(content="完成", name="run_inspection", tool_call_id="one")]
        with self.assertRaises(ToolInputError):
            check_inspection_request(messages, "all", "")
        check_inspection_request([*messages, HumanMessage(content="重新巡检全网")], "all", "")


@unittest.skipUnless(URI.endswith("/lma_test"), "需隔离的 lma_test")
class DelegationTests(unittest.TestCase):
    def test_chat_and_inspection_report_share_the_completed_batch(self):
        asyncio.run(migrate_database(URI), loop_factory=asyncio.SelectorEventLoop)
        model = ScriptedModel(script=[
            AIMessage(content="", tool_calls=[{"id": "run1", "name": "run_inspection",
                                              "args": {"scope": "group", "name": "K3"}}]),
            AIMessage(content="巡检已完成"),
        ])
        self.enterContext(patch("app.server.api._get_llm", return_value=model))
        self.enterContext(patch("app.agent.graph._get_summary_model", return_value=model))
        self.enterContext(patch("app.inspection.lab.vision_configured", return_value=False))
        self.enterContext(patch("app.navr.review.vision_configured", return_value=False))
        settings = Settings(_env_file=None, database_uri=URI, context_model_context=100000, context_token_threshold=90000, context_keep_tokens=1000)
        app = create_app(settings, platform_client_factory=lambda: FakeBeidou(unavailable=True))
        options = {"loop_factory": asyncio.SelectorEventLoop} if sys.platform == "win32" else {}
        client = self.enterContext(TestClient(app, backend_options=options))
        key = client.post("/sessions", json={"name": "巡检验证"}).json()["id"]
        self.addCleanup(client.delete, f"/sessions/{key}")
        response = client.post(f"/sessions/{key}/runs", json={
            "messages": [{"type": "human", "content": "巡检 K3 分组", "id": str(uuid4())}],
        })
        self.assertIn("inspection_brief", response.text)
        brief = model.inputs[-1][-1].artifact
        batch = brief["data"]["inspection_id"]
        report = client.get(f"/lab/inspections/{batch}/report").json()
        self.assertEqual(report["total"], 2)
        first, second = report["rows"]
        self.assertEqual(first["screening"], "建议调查")
        self.assertEqual(second["screening"], "暂无法分析")
        self.assertGreater(first["navr"]["supported_days"], 300)
        short = client.get(f"/lab/inspections/{batch}/report?include_images=false").json()
        self.assertEqual(short["rows"][0]["navr"]["images"], [])
        self.assertNotIn("image", short["rows"][0]["vision"])
        self.assertEqual(short["rows"][0]["navr"]["limitations"], first["navr"]["limitations"])
        self.assertTrue(client.get(f"/lab/inspections/{batch}/report").json()["rows"][0]["navr"]["images"])
        self.assertNotIn("images", model.inputs[-1][-1].content)
        self.assertEqual(client.get("/inspections/latest").json()["inspection"]["status"], "success")
