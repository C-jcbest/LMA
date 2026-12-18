"""将 checkpoint 投影为 assistant-ui 官方 LangGraph 消息；不建立第二份历史。"""

from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage
from app.agent.artifacts import GapArtifact
from app.agent.message_context import evidence_id, is_evidence
from app.agent.tool_protocol import FEEDBACK_CATEGORY, is_tool_feedback


_PUBLIC_CONTENT_BLOCKS = {"text", "tool_call", "tool_call_chunk", "invalid_tool_call"}
_PUBLIC_ADDITIONAL_KWARGS = {"metadata", "lc_source", "created_at"}
_PUBLIC_RESPONSE_METADATA = {"finish_reason", "model_name", "model_provider"}


def _pick(source: dict, allowed: set[str]) -> dict:
    return {key: value for key, value in source.items() if key in allowed}


def project_message(message: BaseMessage) -> dict:
    result = message.model_dump(mode="json")
    if is_tool_feedback(message):
        result["content"] = "查询参数需调整，该调用未取得观测数据。"
        result["artifact"] = {"version": 1, "kind": "tool_feedback", "category": FEEDBACK_CATEGORY}
    if is_evidence(message) and isinstance(result.get("artifact"), dict):
        artifact = result["artifact"]
        artifact["evidence_id"] = evidence_id(message.tool_call_id)
        # 实时结果和 checkpoint 投影共用缺测区间的公开字段名。
        match artifact:
            case {"kind": "gnss_series", "data": {"summary": {"gaps": list() as gaps}}}:
                for index, gap in enumerate(gaps):
                    gaps[index] = GapArtifact.model_validate(gap).model_dump(mode="json", by_alias=True)
    if isinstance(message, (AIMessage, AIMessageChunk)):
        result["content"] = [
            block for block in message.content_blocks
            if block.get("type") in _PUBLIC_CONTENT_BLOCKS
        ]
        result["response_metadata"] = _pick(result.get("response_metadata", {}), _PUBLIC_RESPONSE_METADATA)
    kwargs = _pick(result.get("additional_kwargs", {}), _PUBLIC_ADDITIONAL_KWARGS)
    result["additional_kwargs"] = kwargs
    if isinstance(message, AIMessage) and kwargs.get("created_at"):
        metadata = kwargs.get("metadata") if isinstance(kwargs.get("metadata"), dict) else {}
        kwargs["metadata"] = metadata
        metadata["answered_at"] = kwargs.pop("created_at")
    if kwargs.get("lc_source"):
        metadata = kwargs.get("metadata") if isinstance(kwargs.get("metadata"), dict) else {}
        kwargs["metadata"] = metadata
        metadata["lc_source"] = kwargs["lc_source"]
    return result


def project_state(values: dict) -> dict:
    messages = [project_message(message) for message in values.get("messages", [])]
    for message in reversed(messages):
        if message["type"] != "ai":
            continue
        kwargs = message.setdefault("additional_kwargs", {})
        metadata = kwargs.get("metadata") if isinstance(kwargs.get("metadata"), dict) else {}
        kwargs["metadata"] = metadata
        metadata["lma"] = {
            "context_usage": values.get("context_usage"),
        }
        break
    return {"messages": messages}
