"""按测点归集会话中的依据：结论登记校验与测点调查记录共用同一套身份规则。"""

from dataclasses import dataclass, field

from langchain_core.messages import BaseMessage, ToolMessage

from app.agent.message_context import evidence_id, is_evidence
from app.observations import AXES, finite_number


@dataclass
class StationEvidence:
    station_name: str
    evidence_ids: list[str] = field(default_factory=list)
    displacement_windows: list[tuple[str, str]] = field(default_factory=list)
    displacement_series: list[list[dict]] = field(default_factory=list)

    def add_series(self, data: dict, points: list[dict]) -> None:
        if points:
            self.displacement_windows.append((data["begin_time"], data["end_time"]))
            self.displacement_series.append(points)

    def has_change_samples(self, begin: str, end: str) -> bool:
        """同一分量至少两个不同时刻，重复取得的快照不算新样本。"""
        first_times = {}
        for points in self.displacement_series:
            for point in points:
                time = point["time"]
                if not begin <= time <= end:
                    continue
                for axis in AXES:
                    if finite_number(point.get(axis)) is not None:
                        if first_times.setdefault(axis, time) != time:
                            return True
        return False


def evidence_by_station(messages: list[BaseMessage]) -> dict[str, StationEvidence]:
    stations: dict[str, StationEvidence] = {}

    def entry(station_uuid, station_name) -> StationEvidence | None:
        if not station_uuid or not station_name:
            return None
        return stations.setdefault(str(station_uuid), StationEvidence(station_name))

    for message in messages:
        if not isinstance(message, ToolMessage) or not is_evidence(message):
            continue
        artifact = message.artifact
        data = artifact.get("data", {})
        kind = artifact.get("kind")
        identifier = evidence_id(message.tool_call_id)
        succeeded = artifact.get("status") != "error"
        if kind == "gnss_series":
            item = entry(data.get("station_uuid"), data.get("station_name"))
            if item is None:
                continue
            item.evidence_ids.append(identifier)
            if succeeded:
                item.add_series(data, data.get("points", []))
            comparisons = data.get("comparisons", {})
            for other_uuid, other_name in comparisons.get("station_names", {}).items():
                if other_uuid == data.get("station_uuid") or other_uuid in comparisons.get("failures", {}):
                    continue
                other = entry(other_uuid, other_name)
                if other is not None:
                    other.evidence_ids.append(identifier)
                    if succeeded:
                        other.add_series(data, comparisons.get("snapshots", {}).get(other_uuid, []))
        elif kind in {"acquisition_failure", "navr_review"}:
            item = entry(data.get("station_uuid"), data.get("station_name"))
            if item is not None:
                item.evidence_ids.append(identifier)
        elif kind == "weather":
            location = data.get("location", {})
            item = entry(location.get("station_uuid"), location.get("station_name"))
            if item is not None:
                item.evidence_ids.append(identifier)
        elif kind == "site_environment":
            center = data.get("center_station", {})
            item = entry(center.get("station_uuid"), center.get("station_name"))
            if item is not None:
                item.evidence_ids.append(identifier)
    for item in stations.values():
        item.evidence_ids = list(dict.fromkeys(item.evidence_ids))
    return stations
