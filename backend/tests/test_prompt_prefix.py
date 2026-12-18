import unittest

from langchain_core.messages import AIMessage, HumanMessage

from app.agent.graph import create_lma_agent
from runtime_fixtures import ScriptedModel


class PromptPrefixTests(unittest.IsolatedAsyncioTestCase):
    async def test_follow_up_preserves_the_previous_model_input(self):
        model = ScriptedModel(script=[AIMessage(content="已核对数据"), AIMessage(content="需要雨量资料")])
        graph = create_lma_agent(model, agent_tools=[], summary_model=model)
        first = await graph.ainvoke({"messages": [HumanMessage(content="同组同步跳变")]})
        await graph.ainvoke({"messages": [*first["messages"], HumanMessage(content="与降雨有关吗")]})
        before, after = model.inputs
        self.assertEqual([m.content for m in before], [m.content for m in after[:len(before)]])
        self.assertEqual(first["messages"][0].text, "同组同步跳变")
