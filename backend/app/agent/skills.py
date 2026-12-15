"""仅投影到当前轮的领域规程。路由只使用用户问题和明确的选区类型。"""

import logging
from pathlib import Path

import yaml
from langchain.agents.middleware import AgentMiddleware
from langchain_core.messages import HumanMessage
from pydantic import BaseModel, ConfigDict, Field

logger = logging.getLogger(__name__)


class Skill(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    id: str = Field(pattern=r"^[a-z-]+$")
    name: str = Field(min_length=1)
    triggers: list[str] = Field(min_length=1)
    recommended_tools: list[str] = Field(min_length=1)
    priority: int
    body: str = Field(min_length=1)


def load_skills(folder: Path):
    skills = []
    for path in sorted(folder.glob("*.md")):
        prefix, metadata, body = path.read_text(encoding="utf-8").split("---", 2)
        skill = Skill(**yaml.safe_load(metadata), body=body.strip())
        if prefix.strip() or skill.id != path.stem or not all(skill.triggers):
            raise ValueError(f"技能文件无效：{path.name}")
        skills.append(skill)
    if not skills:
        raise ValueError("领域技能目录为空")
    return sorted(skills, key=lambda skill: -skill.priority)


SKILLS = load_skills(Path(__file__).with_name("prompts") / "skills")


def route(question: HumanMessage):
    text = question.text.lower()
    kwargs = question.additional_kwargs
    for target in kwargs.get("metadata", {}).get("ask_targets", []):
        text += " 降雨" if target.get("kind") == "rainfall" else " 位移"
    selected = [s for s in SKILLS if any(word in text for word in s.triggers)]
    if not selected and kwargs.get("lma_context", {}).get("focus_station"):
        selected = [s for s in SKILLS if s.id == "slow-deformation-investigation"]
    return selected[:2]


class SkillRoutingMiddleware(AgentMiddleware):
    async def awrap_model_call(self, request, handler):
        questions = [m for m in request.state["messages"] if isinstance(m, HumanMessage)
                     and m.additional_kwargs.get("lc_source") != "summarization"]
        if not questions:
            return await handler(request)
        question = questions[-1]
        selected = route(question)
        if not selected:
            return await handler(request)
        logger.info("active_skill_ids=%s", [skill.id for skill in selected])
        rules = "\n\n".join(s.body for s in selected)
        projected = list(request.messages)
        for i in range(len(projected) - 1, -1, -1):
            message = projected[i]
            if isinstance(message, HumanMessage) and message.id == question.id:
                extra = f"<active_skills>\n{rules}\n</active_skills>\n"
                content = message.content
                if isinstance(content, str):
                    content = extra + content
                else:
                    content = [{"type": "text", "text": extra}, *content]
                projected[i] = message.model_copy(update={"content": content})
                break
        return await handler(request.override(messages=projected))
