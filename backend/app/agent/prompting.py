"""加载随 backend 一起部署的静态提示词。"""

from pathlib import Path

from app.agent.skills import SKILLS

_PROMPT_DIR = Path(__file__).with_name("prompts")
SYSTEM_PROMPT = (_PROMPT_DIR / "system.md").read_text(encoding="utf-8")
SYSTEM_PROMPT += "\n可用领域规程：" + "、".join(skill.name for skill in SKILLS) + "。\n"
