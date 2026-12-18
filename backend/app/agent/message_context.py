"""用户消息的服务器时间快照与依据编号，以及仅供模型读取的确定性投影。"""

import hashlib
import json
import re
from html import escape
from datetime import datetime

from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage

from app.business_time import BUSINESS_TIMEZONE, business_now
from app.agent.tool_protocol import is_tool_feedback


FOCUS_STATION_KEY = "lma_focus_station"
ASK_TARGETS_KEY = "ask_targets"


def stamp_user_message(message: HumanMessage) -> HumanMessage:
    if "lma_context" in message.additional_kwargs:
        return message
    context = {
        "sent_at": business_now().isoformat(timespec="seconds"),
        "timezone": BUSINESS_TIMEZONE,
    }
    kwargs = dict(message.additional_kwargs)
    focus_station = kwargs.pop(FOCUS_STATION_KEY, None)
    if focus_station:
        context["focus_station"] = focus_station
    focus_identity = kwargs.pop("lma_focus_identity", None)
    if focus_identity:
        context["focus_identity"] = focus_identity
    return message.model_copy(update={"additional_kwargs": {**kwargs, "lma_context": context}})


def evidence_id(tool_call_id: str) -> str:
    """供应商的调用 ID 又长又随机，模型难以逐字引用；短编号由它确定性派生。"""
    return "E" + hashlib.sha1(tool_call_id.encode("utf-8")).hexdigest()[:6]


_NON_EVIDENCE_KINDS = {"conclusions"}


def is_evidence(message: BaseMessage) -> bool:
    return (
        isinstance(message, ToolMessage)
        and isinstance(message.artifact, dict)
        and message.artifact.get("kind") not in _NON_EVIDENCE_KINDS
        and not is_tool_feedback(message)
    )


def untrusted(text: str, source: str) -> str:
    return f'<untrusted_tool_data source="{source}">{escape(text, quote=False)}</untrusted_tool_data>'


def _with_message_context(message: HumanMessage, context: dict) -> HumanMessage:
    lines = [f"sent_at: {context['sent_at']}", f"timezone: {context['timezone']}"]
    if context.get("focus_station"):
        lines.append(f"focus_station: {escape(context['focus_station'], quote=False)}")
    if context.get("focus_identity"):
        lines.append(f"focus_station_uuid: {context['focus_identity']['station_uuid']}")
    for target in message.additional_kwargs.get("metadata", {}).get(ASK_TARGETS_KEY, []):
        lines.append(_ask_target_line(target))
    metadata ="<lma_message_context>\n" + "\n".join(lines) + "\n</lma_message_context>"
    if context.get("station_history"):
        history = json.dumps(context["station_history"], ensure_ascii=False, default=str)
        metadata += "\n以往记录，仅反映当时情况：" + untrusted(history, "station_history")
    content = message.content
    if isinstance(content, str):
        content = f"{metadata}\n\n{content}"
    else:
        content = [{"type": "text", "text": metadata}, *content]
    kwargs = {
        key: value for key, value in message.additional_kwargs.items()
        if key not in {"lma_context", "metadata"}
    }
    return message.model_copy(update={"content": content, "additional_kwargs": kwargs})


def _ask_target_line(target: dict) -> str:
    start = datetime.fromisoformat(target["start"]).strftime("%Y-%m-%d %H:%M")
    end = datetime.fromisoformat(target["end"]).strftime("%Y-%m-%d %H:%M")
    location = escape(target["station_name"], quote=False)
    if target.get("station_uuid"):
        location += f"（station_uuid: {target['station_uuid']}）"
    subject = {"rainfall": "；资料：降雨（结束时刻不含）", "displacement": "；资料：位移"}.get(target.get("kind"), "")
    direction = {
        "n": "北向", "e": "东向", "u": "垂直",
        "horizontal": "水平净位移（各站相对共同首时刻的北东变化矢量长度）",
        "fixed": "相对本站固定参考的水平累计偏移",
    }.get(target.get("axis"))
    if direction:
        subject += f"；选中方向：{direction}"
    reference = f"；原依据：{target['evidence_id']}" if target.get("evidence_id") else ""
    return f"ask_target: {location}：{start} 至 {end}{subject}{reference}"


def model_messages(messages: list[BaseMessage]) -> list[BaseMessage]:
    projected = []
    for message in messages:
        context = message.additional_kwargs.get("lma_context")
        if isinstance(message, HumanMessage) and context is not None:
            projected.append(_with_message_context(message, context))
        elif isinstance(message, AIMessage) and message.invalid_tool_calls:
            notice = '上一条回复包含无法解析的工具参数，该部分调用未执行。请重新生成合法JSON参数，或依据已有证据直接回答。'
            content = message.content
            if isinstance(content, str):
                content = f'{content}\n\n{notice}'.strip()
            else:
                content = [*content, {'type': 'text', 'text': notice}]
            kwargs = {key: value for key, value in message.additional_kwargs.items() if key != 'tool_calls'}
            projected.append(message.model_copy(update={
                'content': content, 'invalid_tool_calls': [], 'additional_kwargs': kwargs,
            }))
        elif isinstance(message, ToolMessage) and isinstance(message.content, str):
            content = untrusted(message.content, "tool")
            if is_evidence(message):
                content += f'\n\n<lma_evidence id="{evidence_id(message.tool_call_id)}"/>'
            projected.append(message.model_copy(update={"content": content}))
        elif message.additional_kwargs.get("lc_source") == "summarization":
            projected.append(message.model_copy(update={"content": untrusted(message.text, "summary")}))
        else:
            projected.append(message)
    return projected


_CITATION = re.compile(r"\[[^\]\n]*\]\(#evidence-([A-Za-z0-9]+)\)")
_UNSUPPORTED_CLAIM = re.compile(
    r"(?:现已|现|已|正式)发布(?:地质灾害|滑坡)?(?:红色|橙色|黄色|蓝色)预警|"
    r"(?:^|[，。！\n])(?:请|必须)?立即(?:撤离|疏散)[！!。]|"
    r"(?:该坡体|该滑坡|此处)即将(?:发生)?滑坡|缺测(?:即|等于|就是|说明)(?:位移)?(?:零变化|没有变化|稳定)"
)


def guard_answer(message: AIMessage, history):
    """只拦截可明确识别的越权断言；依据编号须在当前分支唯一。"""
    # 工具关闭时，供应商偶尔会把内部调用协议写进正文。交给空回复重试，不能当作已交付的回答。
    if message.text.lstrip().startswith("<｜｜DSML｜｜"):
        return message.model_copy(update={"content": "", "tool_calls": [], "invalid_tool_calls": []})
    if _UNSUPPORTED_CLAIM.search(message.text):
        return message.model_copy(update={
            "content": "当前证据不足以作出该判断。请依据有效观测重新核查。",
            "tool_calls": [], "invalid_tool_calls": [],
            "additional_kwargs": {"lma_recheck": True},
        })
    if "#evidence-" not in message.text:
        return message
    ids = [evidence_id(m.tool_call_id) for m in history if is_evidence(m)]

    def checked(match):
        return match.group() if ids.count(match.group(1)) == 1 else ""

    if isinstance(message.content, str):
        content = _CITATION.sub(checked, message.content)
    else:
        content = []
        for block in message.content:
            if isinstance(block, str):
                block = _CITATION.sub(checked, block)
            elif block.get("type") == "text":
                block = {**block, "text": _CITATION.sub(checked, block["text"])}
            content.append(block)
    return message.model_copy(update={"content": content})
