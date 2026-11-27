"""LLM layer: plain-language description -> scene, clarifying question, or decline.

The model's only output is a call to one of three tools. Its two real decisions
are the generalized coordinates and each position in terms of them. Everything
else (T, V, equations of motion, checks) is done by the deterministic engine.

A scene that fails schema validation, parsing, or a blocking check (units,
energy, rank) is sent back once with the error. A second failure is reported.
"""
from __future__ import annotations

import copy
import json
import os
import time
from dataclasses import dataclass, field
from typing import Any, Optional

from .pipeline import Model, SceneError, build_model, load_scene
from .schema import scene_json_schema

DEFAULT_MODEL = os.environ.get("GSE_MODEL", "claude-opus-5-5")
EFFORT = os.environ.get("GSE_EFFORT", "high")
FALLBACK_BETA = "server-side-fallback-2026-07-01"
# Models that accept the server-side refusal fallback parameter.
_FALLBACK_MODELS = {"claude-fable-5-2", "claude-fable-5-1", "claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5"}

# Dollars per million tokens (input, output), for cost reporting in the benchmark.
PRICES = {
    "claude-fable-5-2": (8.0, 40.0),
    "claude-opus-5-5": (4.0, 20.0),
    "claude-opus-5": (5.0, 25.0),
    "claude-sonnet-5-5": (2.0, 10.0),
    "claude-sonnet-5": (2.0, 10.0),
    "claude-haiku-5-5": (0.10, 0.50),
}


class LLMUnavailable(RuntimeError):
    """The anthropic package or API credentials are missing."""


def _inline_refs(schema: dict) -> dict:
    """Inline $ref/$defs so the tool schema is self-contained."""
    defs = schema.get("$defs", {})

    def walk(node):
        if isinstance(node, dict):
            if "$ref" in node:
                name = node["$ref"].split("/")[-1]
                merged = {**walk(copy.deepcopy(defs[name])), **{k: v for k, v in node.items() if k != "$ref"}}
                return merged
            return {k: walk(v) for k, v in node.items() if k != "$defs"}
        if isinstance(node, list):
            return [walk(x) for x in node]
        return node

    return walk(schema)


def tool_definitions() -> list[dict]:
    scene_schema = _inline_refs(scene_json_schema())
    return [
        {
            "name": "emit_scene",
            "description": (
                "Emit the scene description for the system. Positions only: never T, V or "
                "equations of motion. Include `dof` with the count and a one-line justification."
            ),
            "input_schema": {
                "type": "object",
                "properties": {"scene": scene_schema},
                "required": ["scene"],
            },
        },
        {
            "name": "ask_clarification",
            "description": (
                "Ask the user one question when the description leaves something physically "
                "meaningful open (rigid rod or spring? planar or 3D? massive pulley?). "
                "Do not ask about missing numbers: choose sensible defaults instead."
            ),
            "input_schema": {
                "type": "object",
                "properties": {"question": {"type": "string"}},
                "required": ["question"],
            },
        },
        {
            "name": "decline_out_of_scope",
            "description": (
                "Decline systems outside v1 scope: collisions, contact, rolling without slipping "
                "(nonholonomic), fluids, fields, relativity, quantum systems, or full 3D rigid-body "
                "rotation such as a spinning top."
            ),
            "input_schema": {
                "type": "object",
                "properties": {"reason": {"type": "string"}},
                "required": ["reason"],
            },
        },
    ]


_EXAMPLES = ["simple_pendulum", "cart_spring_pendulum", "oscillating_pivot", "coupled_oscillators",
             "physical_pendulum"]


def system_prompt() -> str:
    examples = []
    for name in _EXAMPLES:
        try:
            examples.append(f"<example name=\"{name}\">\n{json.dumps(load_scene(name), indent=1)}\n</example>")
        except FileNotFoundError:
            continue
    return f"""You translate plain-language descriptions of classical mechanical systems into a JSON scene for a
deterministic physics engine. The engine derives the Lagrangian and equations of motion with SymPy and
runs independent checks (units, energy conservation, Jacobian rank, limiting cases). Your job is only geometry:

1. Choose generalized coordinates: the minimum number that captures every degree of freedom.
2. Write the position of every mass as an expression in those coordinates, the parameters, and t (for prescribed motion).

Respond by calling exactly one tool: emit_scene, ask_clarification, or decline_out_of_scope.

Conventions
- SI units. y is up. Angles are measured from the downward vertical, so a pendulum bob is at
  (L*sin(theta), -L*cos(theta)). Right-handed axes; for 3D scenes use [x, y, z] with y up and gravity [0, -1, 0].
- Parameters are "value unit" strings, e.g. "9.81 m/s^2", "40 N/m", "0.5 m", "2 kg". Allowed units:
  kg, g, m, cm, mm, s, N, J, W, Hz, rad, deg, and products/quotients of them.
- Coordinates declare unit ("m" or "rad"), desc, and default initial value and velocity. Set
  "positive": true for quantities that are always positive, such as a spring length.
- Expressions are SymPy syntax over declared names only. Functions: sin, cos, tan, asin, acos, atan, atan2,
  sinh, cosh, tanh, exp, log, sqrt, Abs. Use ^ or ** for powers. The time symbol is t.
- Gravity is a potential: {{"type": "gravity", "g": "g", "direction": [0, -1]}}. Springs connect two
  bodies, points, or "origin", with stiffness k and rest length. A custom potential is allowed only for a
  potential the description states explicitly.
- Fixed anchors go in "points"; prescribed motions (a pivot moving as A*cos(w*t)) go in "drivers" and the
  bodies attached to them must include that motion in their own positions.
- Planar rigid bodies go in "rigid_bodies" with the moment of inertia about the center of mass, the
  center-of-mass position and the rotation angle.
- Inextensible strings over massless pulleys are constraints: express both masses with one coordinate.
- Always fill "dof" with the count and a one-line justification, e.g. "cart: 1, spring length: 1, swing angle: 1 -> 3".
- Fill "render": a style for each body (radius in m, a hex color, sphere or box; trail true for interesting
  bodies) and links (rod, spring, string) that show how things are connected.
- When you know a textbook result for a limit (e.g. small-oscillation frequency), add it to "expectations";
  these are checked numerically and only produce warnings.
- Missing numbers do not need a question: pick sensible defaults (the user can change them with sliders).
- Never put physics (T, V, Lagrangian, forces, equations of motion) anywhere in the scene. If the schema
  cannot express the system, ask or decline instead.

Worked examples:
{chr(10).join(examples)}
"""


@dataclass
class DescribeResult:
    kind: str                                   # scene | question | decline | error
    scene: Optional[dict] = None
    model: Optional[Model] = None
    question: Optional[str] = None
    reason: Optional[str] = None
    error: Optional[str] = None
    attempts: int = 0
    llm_model: str = ""
    usage: dict = field(default_factory=lambda: {"input_tokens": 0, "output_tokens": 0})
    latency_s: float = 0.0
    transcript: list = field(default_factory=list)

    @property
    def cost_usd(self) -> float:
        pin, pout = PRICES.get(self.llm_model, (0.0, 0.0))
        return (self.usage["input_tokens"] * pin + self.usage["output_tokens"] * pout) / 1e6

    def to_dict(self) -> dict:
        out: dict[str, Any] = {"kind": self.kind, "attempts": self.attempts, "llm_model": self.llm_model,
                               "usage": self.usage, "cost_usd": self.cost_usd, "latency_s": self.latency_s}
        if self.scene is not None:
            out["scene"] = self.scene
        if self.model is not None:
            out["model"] = self.model.describe()
        for k in ("question", "reason", "error"):
            if getattr(self, k):
                out[k] = getattr(self, k)
        return out


def _client():
    try:
        import anthropic
    except ImportError as exc:  # pragma: no cover - depends on environment
        raise LLMUnavailable("install the 'anthropic' package (pip install -e '.[llm]')") from exc
    return anthropic.Anthropic()


def _call(client, model: str, messages: list, tools: list, system: str):
    import anthropic

    kwargs = dict(
        model=model,
        max_tokens=16000,
        system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
        tools=tools,
        tool_choice={"type": "auto"},
        output_config={"effort": EFFORT},
        messages=messages,
    )
    try:
        if model in _FALLBACK_MODELS:
            return client.beta.messages.create(betas=[FALLBACK_BETA], fallbacks="default", **kwargs)
        return client.messages.create(**kwargs)
    except anthropic.AuthenticationError as exc:
        raise LLMUnavailable("Claude API credentials are missing or invalid (set ANTHROPIC_API_KEY)") from exc
    except TypeError as exc:
        # Raised by the SDK when no authentication method can be resolved.
        if "auth" in str(exc).lower() or "api_key" in str(exc).lower():
            raise LLMUnavailable("Claude API credentials are missing (set ANTHROPIC_API_KEY)") from exc
        raise


def _tool_call(response):
    for block in response.content:
        if getattr(block, "type", None) == "tool_use":
            return block
    return None


def _validate(scene: dict) -> tuple[Optional[Model], Optional[str]]:
    try:
        model = build_model(scene)
    except SceneError as exc:
        return None, str(exc)
    except Exception as exc:  # noqa: BLE001 - any engine failure is reported back to the model
        return None, f"engine error: {type(exc).__name__}: {exc}"
    if not model.ok:
        return model, model.failure_message()
    return model, None


def describe_system(text: str, *, model: Optional[str] = None, history: Optional[list] = None,
                    client=None, max_attempts: int = 2) -> DescribeResult:
    """Turn a description into a verified model, a question, or a decline.

    `history` holds earlier turns as [{"role": "user"|"assistant", "content": str}] so a
    user's answer to a clarifying question can be sent back.
    """
    llm_model = model or DEFAULT_MODEL
    client = client or _client()
    tools = tool_definitions()
    system = system_prompt()
    messages: list = [dict(m) for m in (history or [])]
    messages.append({"role": "user", "content": text})
    result = DescribeResult(kind="error", llm_model=llm_model)
    start = time.monotonic()
    try:
        for attempt in range(1, max_attempts + 1):
            result.attempts = attempt
            response = _call(client, llm_model, messages, tools, system)
            usage = getattr(response, "usage", None)
            if usage is not None:
                result.usage["input_tokens"] += int(getattr(usage, "input_tokens", 0) or 0)
                result.usage["input_tokens"] += int(getattr(usage, "cache_read_input_tokens", 0) or 0)
                result.usage["input_tokens"] += int(getattr(usage, "cache_creation_input_tokens", 0) or 0)
                result.usage["output_tokens"] += int(getattr(usage, "output_tokens", 0) or 0)
            if getattr(response, "stop_reason", None) == "refusal":
                result.kind, result.error = "error", "the model declined to answer this request"
                return result
            call = _tool_call(response)
            if call is None:
                text_out = " ".join(getattr(b, "text", "") for b in response.content if getattr(b, "type", "") == "text")
                result.kind, result.error = "error", "model did not call a tool: " + text_out[:500]
                return result
            args = call.input if isinstance(call.input, dict) else json.loads(call.input)
            result.transcript.append({"tool": call.name, "input": args})
            if call.name == "ask_clarification":
                result.kind, result.question = "question", args.get("question", "")
                return result
            if call.name == "decline_out_of_scope":
                result.kind, result.reason = "decline", args.get("reason", "")
                return result
            scene = args.get("scene")
            if isinstance(scene, str):
                try:
                    scene = json.loads(scene)
                except json.JSONDecodeError:
                    scene = None
            if not isinstance(scene, dict):
                err = "emit_scene needs a 'scene' object"
                built = None
            else:
                built, err = _validate(scene)
            result.scene = scene
            if err is None:
                result.kind, result.model, result.error = "scene", built, None
                return result
            result.kind, result.error, result.model = "error", err, built
            # Send the error back once.
            messages.append({"role": "assistant", "content": response.content})
            messages.append({"role": "user", "content": [{
                "type": "tool_result", "tool_use_id": call.id, "is_error": True,
                "content": f"The scene was rejected: {err}\nFix the scene and call emit_scene again "
                           "(or ask/decline if the system cannot be expressed).",
            }]})
        return result
    finally:
        result.latency_s = time.monotonic() - start
