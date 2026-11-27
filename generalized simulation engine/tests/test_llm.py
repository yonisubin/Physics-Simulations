"""LLM layer with a scripted fake client (no network)."""
from types import SimpleNamespace as NS

import pytest

from gse.llm import describe_system, system_prompt, tool_definitions


class FakeClient:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []
        self.messages = NS(create=self._create)
        self.beta = NS(messages=NS(create=self._create))

    def _create(self, **kwargs):
        self.calls.append(kwargs)
        name, payload = self.replies.pop(0)
        block = NS(type="tool_use", id=f"tu_{len(self.calls)}", name=name, input=payload)
        return NS(content=[block], stop_reason="tool_use",
                  usage=NS(input_tokens=1000, output_tokens=200, cache_read_input_tokens=0,
                           cache_creation_input_tokens=0))


def test_scene_first_try(scene):
    client = FakeClient([("emit_scene", {"scene": scene("simple_pendulum")})])
    res = describe_system("a simple pendulum", client=client)
    assert res.kind == "scene"
    assert res.model is not None and res.model.ok
    assert res.attempts == 1
    call = client.calls[0]
    assert call["model"] == "claude-opus-5-5"
    assert call["tool_choice"] == {"type": "auto"}
    assert call["fallbacks"] == "default"
    assert res.cost_usd > 0


def test_retry_with_error_then_success(scene):
    bad = scene("simple_pendulum")
    bad["bodies"]["bob"]["pos"] = ["L*sin(theta)", "-L*cos(thta)"]
    client = FakeClient([("emit_scene", {"scene": bad}),
                         ("emit_scene", {"scene": scene("simple_pendulum")})])
    res = describe_system("a simple pendulum", client=client)
    assert res.kind == "scene"
    assert res.attempts == 2
    retry_msgs = client.calls[1]["messages"]
    tool_result = retry_msgs[-1]["content"][0]
    assert tool_result["type"] == "tool_result" and tool_result["is_error"]
    assert "thta" in tool_result["content"]


def test_check_failure_is_sent_back(scene):
    bad = scene("simple_pendulum")
    bad["bodies"]["bob"]["pos"] = ["sin(theta)", "-L*cos(theta)"]   # units error
    client = FakeClient([("emit_scene", {"scene": bad}), ("emit_scene", {"scene": bad})])
    res = describe_system("a simple pendulum", client=client)
    assert res.kind == "error"
    assert res.attempts == 2
    assert "units check failed" in res.error


def test_clarifying_question():
    client = FakeClient([("ask_clarification", {"question": "Is the rod rigid or a spring?"})])
    res = describe_system("a mass hanging from a pivot on a rod", client=client)
    assert res.kind == "question"
    assert "rigid" in res.question


def test_decline():
    client = FakeClient([("decline_out_of_scope", {"reason": "collisions are out of scope"})])
    res = describe_system("two billiard balls colliding", client=client)
    assert res.kind == "decline"


def test_history_is_forwarded(scene):
    client = FakeClient([("emit_scene", {"scene": scene("spring_pendulum")})])
    history = [{"role": "user", "content": "a mass on a pivot"},
               {"role": "assistant", "content": "Rigid rod or spring?"}]
    describe_system("a spring", client=client, history=history)
    assert [m["role"] for m in client.calls[0]["messages"]] == ["user", "assistant", "user"]


def test_non_fallback_model_uses_plain_endpoint(scene):
    client = FakeClient([("emit_scene", {"scene": scene("simple_pendulum")})])
    describe_system("pendulum", client=client, model="claude-haiku-5-5")
    assert "fallbacks" not in client.calls[0]


def test_prompt_and_tools():
    tools = tool_definitions()
    assert [t["name"] for t in tools] == ["emit_scene", "ask_clarification", "decline_out_of_scope"]
    assert "$ref" not in str(tools)
    assert "angles are measured from the downward vertical" in system_prompt().lower()
