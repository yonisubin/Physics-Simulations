import copy
import json
from pathlib import Path

import pytest

SCENES = Path(__file__).resolve().parent.parent / "scenes"


def load(name: str) -> dict:
    return copy.deepcopy(json.loads((SCENES / f"{name}.json").read_text()))


@pytest.fixture
def scene():
    return load
