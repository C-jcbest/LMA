import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from langchain_core.messages import AIMessage, HumanMessage

from app.agent.graph import create_lma_agent
from app.agent.skills import SKILLS, load_skills, route
from runtime_fixtures import ScriptedModel


class SkillTests(unittest.IsolatedAsyncioTestCase):
    def test_intents(self):
        for text, expected in [
            ("最近怎么样", "slow-deformation-investigation"),
            ("和降雨有关吗", "multi-source-correlation"),
            ("同组同步跳变", "group-common-mode-diagnosis"),
            ("请巡检这一组", "routine-inspection-reporting"),
            ("找过去两年活动区间", "navr-visual-review"),
        ]:
            self.assertEqual([s.id for s in route(HumanMessage(content=text))], [expected])
        with TemporaryDirectory() as folder:
            Path(folder, "invalid.md").write_text("invalid", encoding="utf-8")
            with self.assertRaises(ValueError):
                load_skills(Path(folder))

    async def test_projection_keeps_prompt_static_and_history_clean(self):
        model = ScriptedModel(script=[AIMessage(content="完成"), AIMessage(content="完成")])
        graph = create_lma_agent(model, agent_tools=[], summary_model=model)
        for text in ["同组同步跳变", "与降雨有关吗"]:
            question = HumanMessage(content=text)
            state = await graph.ainvoke({"messages": [question]})
            self.assertEqual(state["messages"][0].text, text)
            for skill in SKILLS:
                self.assertEqual(skill.body in model.inputs[-1][-1].text, skill in route(question))
        self.assertEqual(model.inputs[0][0].text, model.inputs[1][0].text)
