"""生产工具协议：错误状态、请求前校验、部分证据与不可公开诊断。"""
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch


import httpx
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.messages.utils import convert_to_openai_messages
from langchain_core.tools import tool
from app.agent import graph, summarization, tools, weather, site
from app.agent.tool_protocol import ToolFailure, ToolInputError, tool_error_result, tool_result
from app.beidou.schemas import GnssDataPoint, Station
from app.monitoring_data import MonitoringData, _SeriesCache


def station(name="测试站", uuid="11111111-1111-1111-1111-111111111111", **values):
    return Station(station_uuid=uuid, station_name=name, station_type=values.pop("station_type", 3),
                   group_uuid="group", group_name="测试组", **values)


def hourly_points(count):
    return [GnssDataPoint(data_time=f"2026-09-01 0{i}:00:00", n="1", e="2", u="3") for i in range(count)]
from runtime_fixtures import FakePlatform, ScriptedModel


class ToolProtocolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        settings = SimpleNamespace(agent_max_retries=2, agent_retry_initial_delay=0.5, agent_retry_max_delay=4.0,
            agent_model_run_limit=20, agent_tool_run_limit=40, llm_model="test", context_token_threshold=800000,
            context_model_context=1048576, context_keep_tokens=400000, context_summary_max_tokens=2000)
        for module in (graph, summarization):
            patcher = patch.object(module, "get_settings", return_value=settings)
            patcher.start()
            self.addCleanup(patcher.stop)

    def use_platform(self, platform):
        patcher = patch("app.monitoring_data.build_platform_client", return_value=platform)
        patcher.start()
        self.addCleanup(patcher.stop)
        return platform

    async def run_tool(self, agent_tool, args):
        model = ScriptedModel(script=[AIMessage(content="", tool_calls=[{
            "id": "call", "name": agent_tool.name, "args": args}]), AIMessage(content="依据可用证据继续说明")])
        agent = graph.create_lma_agent(model, agent_tools=[agent_tool], retry_delay=0,
            summary_model=ScriptedModel(script=[]))
        result = await agent.ainvoke({"messages": [{"role": "user", "content": "查询监测证据"}]})
        message = next(m for m in result["messages"] if isinstance(m, ToolMessage))
        self.assertEqual(result["messages"][-1].content, "依据可用证据继续说明")
        return message, model

    def test_injected_tool_call_id_is_not_exposed_to_model(self):
        for agent_tool in (site.inspect_site_environment,):
            with self.subTest(tool=agent_tool.name):
                schema = agent_tool.tool_call_schema.model_json_schema()
                self.assertNotIn("tool_call_id", schema.get("properties", {}))
                self.assertNotIn("tool_call_id", schema.get("required", []))

    async def test_upstream_data_validation_is_not_classified_as_model_input_feedback(self):
        from pydantic import BaseModel
        from app.agent.tool_protocol import is_tool_feedback
        from app.server.messages import project_message

        class PlatformData(BaseModel):
            coordinate: float

        @tool
        def read_platform_data() -> str:
            """读取平台返回的数据。"""
            PlatformData.model_validate({'coordinate': 'PRIVATE_PLATFORM_VALUE'})
            return 'unreachable'

        message, _ = await self.run_tool(read_platform_data, {})
        self.assertEqual(message.status, 'error')
        self.assertFalse(is_tool_feedback(message))
        self.assertNotIn('PRIVATE_PLATFORM_VALUE', str(project_message(message)))

    def test_partial_error_envelope_keeps_canonical_error_status(self):
        message, artifact = tool_error_result(
            "仅取得部分证据",
            tool_call_id="call-partial",
            tool_name="partial_tool",
            kind="station_list",
            data={
                "total": 0, "stations": [],
            },
        )
        self.assertEqual(message.status, "error")
        self.assertIs(message.artifact, artifact)
        self.assertEqual(artifact["version"], 1)
        self.assertEqual(artifact["kind"], "station_list")
        self.assertEqual(artifact["status"], "error")
        self.assertEqual(artifact["error"]["message"], "仅取得部分证据")

    async def test_station_not_found_is_error_and_model_can_continue(self):
        platform = self.use_platform(FakePlatform())
        message, _ = await self.run_tool(tools.get_displacement, {
            "station_name_or_uuid": "不存在的站点", "begin_time": "2026-09-01 00:00:00",
            "end_time": "2026-09-02 00:00:00"})
        self.assertEqual(message.status, "error")
        self.assertIn("未找到", message.content)
        self.assertIsNone(message.artifact)
        self.assertEqual(platform.requests, [])

    async def test_unknown_group_is_reported_for_the_model_to_correct(self):
        self.use_platform(FakePlatform(stations=[station()]))
        message, _ = await self.run_tool(tools.find_stations, {"group_name": "不存在的分组"})
        self.assertEqual(message.status, "error")
        self.assertIn("未找到", message.content)

    async def test_find_stations_returns_groups_and_stations_together(self):
        from app.beidou.schemas import StationGroup
        group = StationGroup(group_uuid="group", group_name="测试组", station_count=1)
        self.use_platform(FakePlatform(stations=[station(latitude="30.1", longitude="103.2")], groups=[group]))
        message, _ = await self.run_tool(tools.find_stations, {"group_name": "测试"})
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["data"]["groups"][0]["group_name"], "测试组")
        self.assertEqual(message.artifact["data"]["stations"][0]["latitude"], 30.1)

    async def test_invalid_args_never_access_source(self):
        base = {"station_name_or_uuid": "测试站", "begin_time": "2026-09-01 00:00:00",
                "end_time": "2026-09-02 00:00:00"}
        cases = [(tools.get_displacement, {**base, **invalid}) for invalid in [
            {"begin_time": "secret://internal"}, {"end_time": base["begin_time"]}, {"old_option": True},
            {"sampling": "daily", "sample_times": []}, {"sampling": "daily", "sample_times": ["15:30"]},
            {"sample_times": ["15:00"]}, {"split_time": "2026-09-03 00:00:00"}]]
        cases += [(tools.find_stations, {"station_status": 999}),
                  (weather.query_weather, {"latitude": 30}),
                  (weather.query_weather, {"latitude": 30, "longitude": 120, "forecast_days": 17}),
                  (weather.query_weather, {"latitude": 30, "longitude": 120, "forecast_days": -1}),
                  (weather.query_weather, {"latitude": 30, "longitude": 120, "start_date": "1939-12-31", "end_date": "1940-01-05"}),
                  (weather.query_weather, {"latitude": 30, "longitude": 120, "start_date": "2025-01-01", "end_date": "2026-09-05"})]
        platform = self.use_platform(FakePlatform(stations=[station()]))
        with patch.object(weather, "_fetch_json") as fetch:
            for agent_tool, args in cases:
                with self.subTest(tool=agent_tool.name, args=args):
                    message, _ = await self.run_tool(agent_tool, args)
                    self.assertEqual(message.status, "error")
                    self.assertIn("参数", message.content)
                    self.assertIsNone(message.artifact)
                    self.assertNotIn("secret://", str(message))
            fetch.assert_not_called()
        self.assertEqual(platform.requests, [])

    async def test_exact_station_name_wins_over_longer_names_containing_it(self):
        platform = FakePlatform(stations=[station("MS10", "uuid-10"), station("MS1", "uuid-1")])
        data = MonitoringData(_SeriesCache(), lambda: platform)
        self.assertEqual((await data.resolve_station("MS1")).station_uuid, "uuid-1")
        with self.assertRaises(ToolFailure):
            await data.resolve_station("MS")

    async def test_station_names_ignore_case_separators_and_leading_zeros(self):
        platform = FakePlatform(stations=[station("SCWM-04", "uuid-4"), station("SCWM-40", "uuid-40")])
        data = MonitoringData(_SeriesCache(), lambda: platform)
        self.assertEqual((await data.resolve_station("scwm4")).station_uuid, "uuid-4")
        self.assertEqual((await data.resolve_station("SCWM 040")).station_uuid, "uuid-40")
        with self.assertRaises(ToolInputError):
            await data.resolve_station("scwm")
        with self.assertRaises(ToolInputError):
            await data.resolve_station("不存在")

    async def test_future_part_of_window_is_not_counted_as_missing(self):
        from datetime import datetime
        from app.business_time import BUSINESS_TZ
        points = [GnssDataPoint(data_time=f"2026-09-01 {hour:02d}:00:00", n="1", e="2", u="3") for hour in range(11)]
        self.use_platform(FakePlatform(stations=[station()], series={"11111111-1111-1111-1111-111111111111": points}))
        with patch("app.monitoring_data.business_now", return_value=datetime(2026, 9, 1, 10, 30, tzinfo=BUSINESS_TZ)):
            message, _ = await self.run_tool(tools.get_displacement, {
                "station_name_or_uuid": "测试站", "begin_time": "2026-09-01 00:00:00", "end_time": "2026-09-01 23:59:59"})
        quality = message.artifact["data"]["quality"]
        self.assertEqual((quality["expected"], quality["missing"]), (11, 0))
        self.assertEqual(quality["requested_end"], "2026-09-01 23:59:59")
        self.assertEqual(quality["evaluated_until"], "2026-09-01 10:30:00")

    async def test_empty_data_returns_success_status_and_zero_points(self):
        neighbor = station("邻近站", "22222222-2222-2222-2222-222222222222", latitude="30.2", longitude="103.3")
        platform = self.use_platform(FakePlatform(stations=[station(latitude="30.1", longitude="103.2"), neighbor]))
        message, _ = await self.run_tool(tools.get_displacement, {
            "station_name_or_uuid": "测试站", "begin_time": "2026-09-01 00:00:00", "end_time": "2026-09-02 00:00:00"})
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["data"]["total_points"], 0)
        self.assertEqual(message.artifact["data"]["points"], [])
        self.assertEqual(message.artifact["data"]["summary"]["n"]["count"], 0)
        self.assertEqual(json.loads(message.content)["quality"]["missing_samples"], 25)
        self.assertEqual(message.artifact["data"]["location"], {
            "group_name": "测试组", "latitude": 30.1, "longitude": 103.2, "coordinate_system": "WGS84",
            "group_stations": [{
                "station_uuid": neighbor.station_uuid, "station_name": "邻近站", "station_type": "移动站RTK模式",
                "latitude": 30.2, "longitude": 103.3,
            }],
        })
        self.assertNotIn("latitude", message.content)
        self.assertNotIn("邻近站", message.content)
        self.assertEqual(len(platform.requests), 1)

    async def test_internal_error_is_logged_but_never_exposed(self):
        @tool
        def broken():
            """测试内部异常。"""
            raise RuntimeError("secret://host/private?token=TEST_PRIVATE")
        with self.assertLogs(graph.logger, level="WARNING") as logs:
            message, model = await self.run_tool(broken, {})
        self.assertEqual(message.status, "error")
        self.assertIn("TEST_PRIVATE", "\n".join(logs.output))
        self.assertNotIn("TEST_PRIVATE", str(message))
        self.assertNotIn("TEST_PRIVATE", str(model.inputs))

    async def test_transient_error_retries_then_returns_controlled_error(self):
        calls = []
        @tool
        def unavailable():
            """测试瞬时失败。"""
            calls.append(1)
            raise httpx.ConnectError("secret://host?token=TEST_PRIVATE")
        with self.assertLogs(graph.logger, level="WARNING"):
            message, _ = await self.run_tool(unavailable, {})
        self.assertEqual(len(calls), 3)
        self.assertEqual(message.status, "error")
        self.assertIn("暂不可用", message.content)
        self.assertIsNone(message.artifact)
        self.assertNotIn("TEST_PRIVATE", str(message))

    async def test_empty_site_evidence_returns_standard_success(self):
        self.use_platform(FakePlatform(stations=[station(latitude="30", longitude="120")]))
        with patch.object(site, "_fetch_terrain", AsyncMock(return_value=({"slope_degrees": 12}, None))), \
             patch.object(site, "_fetch_geology", AsyncMock(return_value=(None, None))):
            message, _ = await self.run_tool(site.inspect_site_environment, {"station_name_or_uuid": "测试站"})
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["status"], "success")
        self.assertEqual(message.artifact["data"]["terrain"]["slope_degrees"], 12)
        self.assertIsNone(message.artifact["data"].get("geology"))
        self.assertNotIn("error", message.artifact)
        self.assertEqual(message.artifact["limitations"], [])

    async def test_weather_forecast_days_zero_is_valid(self):
        fetch = AsyncMock(side_effect=[
            {"current": {"temperature_2m": 22, "wind_speed_10m": 5}, "daily": {}},
            {"daily": {}},
        ])
        with patch.object(weather, "_fetch_json", fetch):
            message, _ = await self.run_tool(weather.query_weather, {
                "latitude": 30, "longitude": 120, "forecast_days": 0
            })
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["data"]["query"]["forecast_days"], 0)
        self.assertIsNone(message.artifact["data"].get("forecast"))

    async def test_long_hourly_weather_stays_in_evidence_but_not_in_model_context(self):
        hours = [f"2026-08-{day:02d}T{hour:02d}:00" for day in range(1, 11) for hour in range(24)]
        fetch = AsyncMock(side_effect=[
            {"current": {}, "daily": {}},
            {"daily": {"time": ["2026-08-01"], "precipitation_sum": [3.2]},
             "hourly": {"time": hours, "precipitation": [0.1] * len(hours)}},
        ])
        with patch.object(weather, "_fetch_json", fetch):
            message, _ = await self.run_tool(weather.query_weather, {
                "latitude": 30, "longitude": 120, "start_date": "2026-08-01", "end_date": "2026-08-10", "hourly": True,
            })
        self.assertEqual(len(message.artifact["data"]["history"]["hourly"]["time"]), 240)
        content = json.loads(message.content)
        self.assertNotIn("hourly", content["history"])
        self.assertIn("hourly_note", content["history"])
        self.assertEqual(fetch.await_args_list[1].args[1]["hourly"], "precipitation")

    async def test_long_daily_weather_summarizes_for_model_while_preserving_full_artifact(self):
        from datetime import date, timedelta
        start = date(2026, 6, 1)
        days = [(start + timedelta(days=i)).isoformat() for i in range(45)]
        rains = [35.0 if i == 20 else 0.0 for i in range(45)]
        fetch = AsyncMock(side_effect=[
            {"current": {}, "daily": {}},
            {"daily": {"time": days, "precipitation_sum": rains}},
        ])
        with patch.object(weather, "_fetch_json", fetch):
            message, _ = await self.run_tool(weather.query_weather, {
                "latitude": 30, "longitude": 120, "start_date": days[0], "end_date": days[-1],
            })
        self.assertEqual(len(message.artifact["data"]["history"]["daily"]["time"]), 45)
        content = json.loads(message.content)
        self.assertNotIn("daily", content["history"])
        summary = content["history"]["daily_summary"]
        self.assertEqual(summary["days_count"], 45)
        self.assertEqual(summary["notable_rain_days"][0]["date"], days[20])

    def test_monthly_rain_distinguishes_unknown_from_dry(self):
        days = [{"date": f"2026-11-{i:02d}", "value": None} for i in range(1, 31)]
        points = [{"time": day["date"], "n": 0.001 * i} for i, day in enumerate(days)]
        month = weather._monthly_rain_displacement(days, points)["months"][0]
        self.assertEqual(month["rain_valid_days"], 0)
        self.assertIsNone(month["rain_mm"])
        self.assertIsNone(month["rainy_days"])
        days[1]["value"] = 0
        month = weather._monthly_rain_displacement(days, points)["months"][0]
        self.assertEqual((month["rain_valid_days"], month["rain_mm"]), (1, 0))

    def test_monthly_axis_excludes_rain_response_buffer(self):
        days = [{"date": "2026-11-01", "value": 0}, {"date": "2026-11-02", "value": 0}]
        points = [{"time": "2026-10-28", "n": 0, "e": 1},
                  {"time": "2026-11-01", "n": 0, "e": 0},
                  {"time": "2026-11-02", "n": .029, "e": 0}]
        result = weather._monthly_rain_displacement(days, points)
        self.assertEqual(result["axis"], "n")
        self.assertEqual(result["months"][0]["main_axis_net_mm"], 29)

    async def test_empty_weather_payload_returns_success(self):
        with patch.object(weather, "_fetch_json", AsyncMock(return_value={})):
            message, _ = await self.run_tool(
                weather.query_weather,
                {"latitude": 30, "longitude": 120},
            )
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["status"], "success")
        self.assertIsNone(message.artifact["data"].get("current"))
        self.assertIsNone(message.artifact["data"]["rain_summary"].get("history_total_precipitation"))
        self.assertEqual(message.artifact["data"]["history"]["daily"]["time"], [])
        self.assertIsNone(message.artifact["data"].get("forecast"))
        self.assertNotIn("message", message.artifact["data"])

    async def test_site_evidence_isolates_external_network_failures(self):
        peer = station(
            uuid="22222222-2222-2222-2222-222222222222",
            name="对比站",
            latitude="30.001",
            longitude="120.0",
        )
        self.use_platform(FakePlatform(stations=[station(latitude="30", longitude="120"), peer]))
        request = httpx.Request("GET", "https://example.invalid")
        response = httpx.Response(503, request=request)
        mock_fetch = AsyncMock(side_effect=[
            httpx.HTTPStatusError("Service Unavailable", request=request, response=response),
            {"success": {"data": [{"name": "泥盆系灰岩", "lith": "石灰岩"}], "refs": {}}},
        ])
        with patch.object(site, "_fetch_json", mock_fetch):
            message, _ = await self.run_tool(site.inspect_site_environment, {"station_name_or_uuid": "测试站"})
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["status"], "partial")
        self.assertEqual(message.artifact["data"]["geology"]["name"], "泥盆系灰岩")
        self.assertIsNone(message.artifact["data"].get("terrain"))
        self.assertTrue(any("缺少地形证据" in item for item in message.artifact["limitations"]))
        facts = json.loads(message.content)
        self.assertEqual(len(facts["same_group_peers"]), 1)
        self.assertEqual(facts["same_group_peers"][0]["station_name"], "对比站")
        self.assertGreater(facts["same_group_peers"][0]["distance_m"], 90)

    async def test_station_weather_includes_notable_rain_and_monthly_summary_without_breaking_artifact(self):
        from datetime import date, datetime, timedelta
        from app.beidou.client import GnssDataPoint
        st = station(latitude="31.5", longitude="103.3")
        start = date(2026, 9, 1)
        days = [(start + timedelta(days=i)).isoformat() for i in range(40)]
        rain = [0.0] * 40
        rain[10], rain[11], rain[12] = 15.0, 12.0, 11.0  # 38mm 过程，单日未达 25mm 大雨
        disp_points = [
            GnssDataPoint(
                data_time=(datetime(2026, 8, 25, 15, 0, 0) + timedelta(days=i)).strftime("%Y-%m-%d %H:%M:%S"),
                n=100.0 - i * 0.0002, e=200.0 + i * 0.0001, u=50.0,
            )
            for i in range(55)
        ]
        self.use_platform(FakePlatform(stations=[st], series={st.station_uuid: disp_points}))

        async def fetch(endpoint, params):
            if endpoint == weather.FORECAST_ENDPOINT:
                return {"timezone": "Asia/Shanghai", "current": {"time": "2026-10-15T12:00", "temperature_2m": 10.0}}
            return {
                "timezone": "Asia/Shanghai",
                "daily": {
                    "time": days,
                    "precipitation_sum": rain,
                    "precipitation_hours": [0] * 40,
                    "temperature_2m_max": [18.0] * 40,
                    "temperature_2m_min": [8.0] * 40,
                    "snowfall_sum": [0.0] * 40,
                    "wind_speed_10m_max": [10.0] * 40,
                    "wind_gusts_10m_max": [20.0] * 40,
                },
            }

        with patch.object(weather, "_fetch_json", AsyncMock(side_effect=fetch)):
            message, _ = await self.run_tool(
                weather.query_weather,
                {"station_name_or_uuid": "测试站", "start_date": days[0], "end_date": days[-1]},
            )
        self.assertEqual(message.status, "success")
        facts = json.loads(message.content)
        self.assertEqual(facts["rain_events"], [])
        self.assertEqual(len(facts["notable_rain_events"]), 1)
        self.assertEqual(facts["notable_rain_events"][0]["total_mm"], 38.0)
        self.assertIsNotNone(facts["notable_rain_events"][0]["rate_before_mm_day"])
        monthly = facts["monthly_rain_displacement"]
        self.assertEqual(len(monthly["months"]), 2)
        for row in monthly["months"]:
            self.assertLessEqual(row["disp_samples"], row["days"])
        # display artifact 严格遵守 WeatherArtifactData，不混入模型专用摘要字段
        self.assertNotIn("notable_rain_events", message.artifact["data"])
        self.assertNotIn("monthly_rain_displacement", message.artifact["data"])

    async def test_site_evidence_without_terrain_or_geology_is_a_failure(self):
        self.use_platform(FakePlatform(stations=[station(latitude="30", longitude="120")]))
        with patch.object(site, "_fetch_json", AsyncMock(side_effect=httpx.ConnectTimeout("timeout"))):
            message, _ = await self.run_tool(site.inspect_site_environment, {"station_name_or_uuid": "测试站"})
        self.assertEqual(message.status, "error")
        self.assertEqual(message.artifact["data"]["center_station"]["latitude"], 30)

    async def test_weather_keeps_history_when_current_weather_fails(self):
        request = httpx.Request("GET", "https://example.invalid")

        async def fetch(endpoint, params):
            if endpoint == weather.FORECAST_ENDPOINT:
                raise httpx.ConnectTimeout("timeout", request=request)
            return {"daily": {"time": ["2026-11-10"], "precipitation_sum": [3.5]}}

        with patch.object(weather, "_fetch_json", AsyncMock(side_effect=fetch)):
            message, _ = await self.run_tool(weather.query_weather, {"latitude": 30, "longitude": 120})
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["status"], "partial")
        self.assertEqual(message.artifact["data"]["rain_summary"]["history_total_precipitation"], 3.5)
        self.assertIsNone(message.artifact["data"].get("current"))
        self.assertIn("当前天气", json.loads(message.content)["limitations"][0])

    async def test_weather_fails_when_both_sources_fail(self):
        with patch.object(weather, "_fetch_json", AsyncMock(side_effect=httpx.ConnectTimeout("timeout"))):
            with self.assertRaises(httpx.ConnectTimeout):
                await weather.query_weather.ainvoke({"latitude": 30, "longitude": 120})

    def test_swapped_coordinates_are_corrected_only_when_detectable(self):
        from app.monitoring_data import station_coordinates
        self.assertEqual(station_coordinates(station(latitude="120.5", longitude="30.2")), (30.2, 120.5))
        self.assertEqual(station_coordinates(station(latitude="30.2", longitude="120.5")), (30.2, 120.5))
        self.assertEqual(station_coordinates(station(latitude="60", longitude="30")), (60.0, 30.0))
        self.assertEqual(station_coordinates(station(latitude="120", longitude="100")), (None, None))

    async def test_success_artifact_not_serialized_to_model(self):
        @tool(response_format="content_and_artifact")
        def evidence():
            """测试模型事实与展示序列分离。"""
            return tool_result(
                {"station_name": "测试站", "net_change_mm": 2},
                kind="computation",
                display={
                    "description": "测试计算",
                    "code": "result = 1",
                    "inputs": [],
                    "result": {"t": "DISPLAY_ONLY"},
                    "truncated": False,
                },
            )
        message, _ = await self.run_tool(evidence, {})
        self.assertEqual(message.status, "success")
        self.assertEqual(message.artifact["data"]["result"]["t"], "DISPLAY_ONLY")
        self.assertNotIn("DISPLAY_ONLY", str(convert_to_openai_messages([message])))
        self.assertIn("net_change_mm", message.content)

