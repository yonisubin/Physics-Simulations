"""Scene description language.

A scene is the only thing the LLM produces. It describes geometry
(coordinates and positions), parameters, potentials and rendering hints.
There is deliberately no field for T, V or equations of motion.

All expressions are strings parsed by gse.parse over declared symbols.
"""
from __future__ import annotations

import keyword
from typing import Annotated, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Expr = str
Quantity = Union[str, float, int]

RESERVED = {"t", "pi", "E", "I", "oo", "sin", "cos", "tan", "exp", "log", "sqrt",
            "sinh", "cosh", "tanh", "asin", "acos", "atan", "atan2", "Abs", "sign",
            "origin"}


def _check_name(name: str) -> str:
    if not name.isidentifier() or keyword.iskeyword(name) or name.startswith("_"):
        raise ValueError(f"{name!r} is not a valid identifier")
    if name in RESERVED:
        raise ValueError(f"{name!r} is reserved")
    if "__" in name:
        raise ValueError(f"{name!r} may not contain '__'")
    return name


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Coordinate(_Strict):
    unit: str = Field(description="Unit of the coordinate: 'm' or 'rad'")
    desc: str = Field("", description="What the coordinate measures")
    initial: Quantity = Field(0.0, description="Default initial value, SI or with unit like '30 deg'")
    velocity: Quantity = Field(0.0, description="Default initial rate of change (SI)")
    positive: bool = Field(False, description="True if the coordinate is always > 0 (e.g. a spring length)")


class Body(_Strict):
    mass: Expr = Field(description="Mass expression, usually a parameter name")
    pos: list[Expr] = Field(min_length=2, max_length=3,
                            description="Position vector (2D or 3D) in terms of coordinates, parameters and t")


class RigidBody(_Strict):
    mass: Expr
    inertia: Expr = Field(description="Moment of inertia about the center of mass (planar)")
    pos: list[Expr] = Field(min_length=2, max_length=3, description="Center-of-mass position")
    angle: Expr = Field(description="Rotation angle of the body about the out-of-plane axis")


class Point(_Strict):
    """A massless point: a fixed anchor or a prescribed (driven) motion."""
    pos: list[Expr] = Field(min_length=2, max_length=3,
                            description="Position in terms of parameters and t only (no coordinates)")


class Gravity(_Strict):
    type: Literal["gravity"]
    g: Expr = "g"
    direction: list[float] = Field(default_factory=lambda: [0, -1], min_length=2, max_length=3)


class Spring(_Strict):
    type: Literal["spring"]
    a: str = Field(description="Body, rigid body or point name (or 'origin')")
    b: str
    k: Expr
    rest: Expr = "0"


class CustomPotential(_Strict):
    type: Literal["custom"]
    expr: Expr = Field(description="Potential energy expression in joules")
    desc: str = ""


Potential = Annotated[Union[Gravity, Spring, CustomPotential], Field(discriminator="type")]


class LinearDamping(_Strict):
    type: Literal["linear"]
    coordinate: str
    b: Expr = Field(description="Damping coefficient: Rayleigh F = 1/2 b qdot^2")


class BodyDrag(_Strict):
    type: Literal["drag"]
    body: str
    b: Expr = Field(description="Linear drag coefficient in kg/s: F = 1/2 b |v|^2")


Dissipation = Annotated[Union[LinearDamping, BodyDrag], Field(discriminator="type")]


class BodyStyle(_Strict):
    radius: float = 0.05
    color: str = "#4f8cff"
    shape: Literal["sphere", "box"] = "sphere"
    trail: bool = False


class Link(_Strict):
    a: str
    b: str
    kind: Literal["rod", "spring", "string"] = "rod"


class Render(_Strict):
    bodies: dict[str, BodyStyle] = Field(default_factory=dict)
    links: list[Link] = Field(default_factory=list)


class DofClaim(_Strict):
    count: int = Field(ge=1)
    justification: str = ""


class Expectation(_Strict):
    """A stated limiting-case expectation, checked numerically (warning only)."""
    kind: Literal["frequency", "acceleration"] = "frequency"
    expr: Expr = Field(description="Expected small-oscillation angular frequency (rad/s), "
                                   "or for kind='acceleration' the expected second derivative of `coordinate` "
                                   "at the default initial state")
    coordinate: Optional[str] = None
    params: dict[str, float] = Field(default_factory=dict,
                                     description="Parameter overrides (SI), e.g. {'k': 1e6} for a stiff limit")
    note: str = ""


class Scene(_Strict):
    title: str = ""
    description: str = ""
    parameters: dict[str, Quantity] = Field(default_factory=dict)
    coordinates: dict[str, Coordinate]
    bodies: dict[str, Body] = Field(default_factory=dict)
    rigid_bodies: dict[str, RigidBody] = Field(default_factory=dict)
    points: dict[str, Point] = Field(default_factory=dict,
                                     description="Fixed anchors and driven points (drivers)")
    drivers: dict[str, Point] = Field(default_factory=dict,
                                      description="Prescribed motions; positions must depend on t")
    potentials: list[Potential] = Field(default_factory=list)
    dissipation: list[Dissipation] = Field(default_factory=list)
    render: Render = Field(default_factory=Render)
    dof: Optional[DofClaim] = None
    expectations: list[Expectation] = Field(default_factory=list)

    @field_validator("parameters", "coordinates", "bodies", "rigid_bodies", "points", "drivers")
    @classmethod
    def _names(cls, v: dict) -> dict:
        for name in v:
            _check_name(name)
        return v

    @model_validator(mode="after")
    def _consistency(self) -> "Scene":
        if not self.bodies and not self.rigid_bodies:
            raise ValueError("scene needs at least one body or rigid body")
        groups = {
            "parameters": set(self.parameters),
            "coordinates": set(self.coordinates),
            "bodies": set(self.bodies) | set(self.rigid_bodies),
            "points": set(self.points) | set(self.drivers),
        }
        seen: dict[str, str] = {}
        for group, names in groups.items():
            for n in names:
                if n in seen:
                    raise ValueError(f"name {n!r} used in both {seen[n]} and {group}")
                seen[n] = group
        if set(self.bodies) & set(self.rigid_bodies):
            raise ValueError("a name is used for both a body and a rigid body")
        if set(self.points) & set(self.drivers):
            raise ValueError("a name is used for both a point and a driver")
        dims = {len(b.pos) for b in [*self.bodies.values(), *self.rigid_bodies.values(),
                                     *self.points.values(), *self.drivers.values()]}
        if len(dims) > 1:
            raise ValueError("all positions must have the same dimension (2 or 3)")
        ndim = dims.pop()
        for p in self.potentials:
            if isinstance(p, Gravity) and len(p.direction) != ndim:
                raise ValueError(f"gravity direction must have {ndim} components")
        anchors = groups["bodies"] | groups["points"] | {"origin"}
        for p in self.potentials:
            if isinstance(p, Spring):
                for end in (p.a, p.b):
                    if end not in anchors:
                        raise ValueError(f"spring end {end!r} is not a body, point or 'origin'")
        for d in self.dissipation:
            if isinstance(d, LinearDamping) and d.coordinate not in self.coordinates:
                raise ValueError(f"damping on unknown coordinate {d.coordinate!r}")
            if isinstance(d, BodyDrag) and d.body not in self.bodies:
                raise ValueError(f"drag on unknown body {d.body!r}")
        for link in self.render.links:
            for end in (link.a, link.b):
                if end not in anchors:
                    raise ValueError(f"render link end {end!r} is not a body, point or 'origin'")
        for e in self.expectations:
            if e.kind == "acceleration" and e.coordinate not in self.coordinates:
                raise ValueError("acceleration expectation needs a valid 'coordinate'")
        for name in self.render.bodies:
            if name not in anchors:
                raise ValueError(f"render style for unknown body {name!r}")
        return self

    @property
    def ndim(self) -> int:
        for group in (self.bodies, self.rigid_bodies):
            for b in group.values():
                return len(b.pos)
        return 2

    @property
    def all_points(self) -> dict[str, Point]:
        return {**self.points, **self.drivers}


def scene_json_schema() -> dict:
    """JSON schema for structured output."""
    return Scene.model_json_schema()
